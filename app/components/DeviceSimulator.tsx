import React, { useEffect, useState, useRef } from 'react';
import { AiOutputParams, OutputPreferences, Language } from '../types';
import { getTexts } from '../utils/translations';

interface DeviceSimulatorProps {
  params: AiOutputParams;
  preferences: OutputPreferences;
  language: Language;
  sensoryLoad: number;
  strategy: 'Soothing';
  bleCharacteristic: any; // Received from App.tsx
  serialWriter: any;      // Received from App.tsx for Serial (Arduino)
  onResendBle?: () => void; // Callback for manual resend
  isResetting: boolean;   // From App.tsx, triggers sending a reset command
  onResetSent: () => void; // Callback to App.tsx when reset command is sent
  // B2: an absolute URL for a soundscape that finished generating AFTER the
  // experience already started on the fallback track. Null/undefined in every
  // other case, including whenever runtime generation is off — which is the
  // default — so this prop changes nothing about the existing behaviour.
  crossfadeSrc?: string | null;
}

// Crossfade length. Long enough that the swap is a change of scenery rather
// than an event: a hard cut, or a fade short enough to be perceived as one, is
// exactly the kind of transient the whole soundscape design avoids.
const CROSSFADE_MS = 2500;
const CROSSFADE_TICK_MS = 50;

const DeviceSimulator: React.FC<DeviceSimulatorProps> = ({ params, preferences, language, sensoryLoad, strategy, bleCharacteristic, serialWriter, onResendBle, isResetting, onResetSent, crossfadeSrc = null }) => {
  // 1. Safety Check: If params is missing/null, don't crash.
  if (!params) {
      return <div className="p-4 text-center text-stone-400">Waiting for parameters...</div>;
  }

  // 2. Destructure with defaults to prevent access errors if AI returns incomplete data
  const {
    light = { color: "#ffffff", brightness: 0, effect: "solid", breath_cycle: 1 },
    wind = { motor_max: 0, motor_min: 0, motor_breath_cycle: 1 },
    sound = { track: "default", playback_speed: 1, volume: 0.5 }
  } = params || {};

  const { enableLight, enableWind, enableSound } = preferences;
  const txt = getTexts(language);

  // Two physical <audio> elements so one track can fade out while another fades
  // in. `audioRef` is a POINTER at whichever of the two is currently live; all
  // the pre-existing playback code keeps talking to `audioRef.current` exactly
  // as it did when there was only one element.
  const channelARef = useRef<HTMLAudioElement | null>(null);
  const channelBRef = useRef<HTMLAudioElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const crossfadeTimerRef = useRef<number | null>(null);
  const crossfadeAbortRef = useRef<(() => void) | null>(null);
  // Once a generated clip has been faded in, it — not params.sound.track — is
  // what should be playing. Cleared as soon as a new analysis proposes a
  // different track, so a stale generated clip can never outlive its round.
  const [overrideTrackSrc, setOverrideTrackSrc] = useState<string | null>(null);
  const requestedTrackRef = useRef<string>(sound.track);
  const [isPlaying, setIsPlaying] = useState(false);
  const [audioError, setAudioError] = useState<string | null>(null);
  const isWritingRef = useRef(false); // Lock for BLE operations
  const [lastSentPayload, setLastSentPayload] = useState<any>(null); // Store last sent payload for resend

  const boundedSensoryLoad = Math.round(Math.max(0, Math.min(100, Number(sensoryLoad) || 0)));
  // This ring visualizes the proposed ambience intensity, not an inferred user state.
  const accentColor = light.color || (boundedSensoryLoad > 70 ? '#fb7185' : '#34d399');

  const clampPwm = (value: number) => Math.round(Math.max(0, Math.min(255, value)));

  // --- Device Send Function (BLE & Serial) ---
  const sendDeviceData = async (payload?: any, isCustomCommand: boolean = false) => {
    // 1. Prepare Data
    let lightBrightness, motorMax, motorMin;
    let currentPayloadToSend: any;

    if (isCustomCommand && payload) {
        // For custom commands like {"p": false}, send directly if serial, or adapt if ble
        currentPayloadToSend = payload;
    } else {
        // Use defaults/optional chaining in case sub-objects are missing
        const l = params.light || { color: "#ffffff", brightness: 0, effect: "solid", breath_cycle: 1 };
        const w = params.wind || { motor_max: 0, motor_min: 0, motor_breath_cycle: 1 };

        lightBrightness = enableLight ? l.brightness : 0;

        // The analysis layer has already enforced the user's motor range.
        // Preserve those displayed values exactly at the hardware boundary.
        motorMax = enableWind ? clampPwm(w.motor_max) : 0;
        motorMin = enableWind ? Math.min(clampPwm(w.motor_min), motorMax) : 0;

        // R3: mirror the serial frame's asymmetric pacer on BLE too. The scalar
        // breath_cycle still rides in light; the optional top-level "br":[inhale,
        // exhale] carries the split. Old firmware ignores the unknown key and
        // stays symmetric. Fall back to a symmetric split when breath is absent.
        const bleBreath = l.breath || { inhaleSec: l.breath_cycle / 2, exhaleSec: l.breath_cycle / 2 };

        // Standard Payload (used for BLE)
        currentPayloadToSend = payload || {
            light: {
                color: l.color,
                brightness: lightBrightness,
                effect: enableLight ? l.effect : 'solid',
                breath_cycle: l.breath_cycle
            },
            fan: {
                motor_max: motorMax,
                motor_min: motorMin,
                motor_breath_cycle: w.motor_breath_cycle
            },
            br: [bleBreath.inhaleSec, bleBreath.exhaleSec]
        };
    }

    setLastSentPayload(currentPayloadToSend); // Store the last full payload, not just custom commands

    let sentSuccessfully = false;

    // 2. Send to Serial (Arduino) if connected
    if (serialWriter) {
        if (isWritingRef.current) {
            console.warn("⚠️ Serial Busy, skipping update");
            return sentSuccessfully;
        }
        try {
            isWritingRef.current = true;
            let serialString;
            if (isCustomCommand) {
                serialString = JSON.stringify(currentPayloadToSend);
            } else {
                // Serial Format: {"l":["#FF0000",200,"breathe",4],"f":[255,80,4],"br":[4,8]}
                // Re-access safe variables
                const l = params.light || { color: "#ffffff", brightness: 0, breath_cycle: 1 };
                const w = params.wind || { motor_breath_cycle: 1 };

                // R3: backward-compatible asymmetric pacer. The cycle already
                // rides in "l"/"f"; the NEW optional top-level "br":[inhale,exhale]
                // carries the split. Old firmware ignores the unknown key and
                // stays symmetric, so no capability handshake is needed. When the
                // analysis omitted breath (legacy result), fall back to a
                // symmetric split of the scalar cycle.
                const breath = l.breath || { inhaleSec: l.breath_cycle / 2, exhaleSec: l.breath_cycle / 2 };

                const serialData = {
                    l: [l.color, lightBrightness, enableLight ? l.effect : 'solid', l.breath_cycle],
                    f: [motorMax, motorMin, w.motor_breath_cycle],
                    br: [breath.inhaleSec, breath.exhaleSec]
                };
                serialString = JSON.stringify(serialData);
            }

            console.log("🔌 Sending Serial Data:", serialString);
            await serialWriter.write(serialString + "\n");
            sentSuccessfully = true;
        } catch (err) {
            console.error("❌ Serial Write Error:", err);
        } finally {
            isWritingRef.current = false;
        }
    }

    // 3. Send to BLE if connected
    if (bleCharacteristic && !isCustomCommand) { // Only send standard structure to BLE, not custom commands like {"p": false}
        if (isWritingRef.current) {
            console.warn("⚠️ BLE Busy, skipping update");
            return sentSuccessfully;
        }

        try {
            isWritingRef.current = true;
            const compactJson = JSON.stringify(currentPayloadToSend);
            console.log("📡 Sending BLE Payload:", compactJson);

            const encoder = new TextEncoder();
            await bleCharacteristic.writeValue(encoder.encode(compactJson));
            console.log("✅ BLE Data Sent Successfully");
            sentSuccessfully = true;
        } catch (err: any) {
            console.error("❌ BLE Write Error:", err);
        } finally {
            isWritingRef.current = false;
        }
    } else if (!serialWriter && !bleCharacteristic) {
        console.log("Device Params Update (No Hardware Connected):", JSON.stringify(currentPayloadToSend, null, 2));
    }
    return sentSuccessfully;
  };

  // --- Handle manual resend ---
  const handleResend = async () => {
    if (!isWritingRef.current) {
       const success = await sendDeviceData(lastSentPayload || undefined);
       if (success && onResendBle) onResendBle();
    }
  };

  // --- Send Data on Params Change ---
  useEffect(() => {
    // Send when params or preferences change, or when connections change
    // Only send if not currently resetting
    if ((bleCharacteristic || serialWriter) && !isResetting) {
      const timer = setTimeout(() => {
        sendDeviceData();
      }, 200);

      return () => clearTimeout(timer);
    }
    // Optimization: Use JSON.stringify to prevent loops from new object references
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(params), enableLight, enableWind, bleCharacteristic, serialWriter, isResetting]);

  // --- Handle Resetting (send "pause" command) ---
  useEffect(() => {
    if (isResetting) {
        const resetCommand = { p: false }; // User requested "p": false for reset

        // For BLE, we send an "all off" payload instead of {"p": false}
        const allOffBlePayload = {
            light: {
                color: "#000000",
                brightness: 0,
                effect: "solid",
                breath_cycle: 0
            },
            fan: {
                motor_max: 0,
                motor_min: 0,
                motor_breath_cycle: 0
            }
        };

        const sendReset = async () => {
            let sentSerial = false;
            let sentBle = false;

            if (serialWriter) {
                try {
                    const serialString = JSON.stringify(resetCommand);
                    console.log("🔌 Sending Serial Reset Command:", serialString);
                    await serialWriter.write(serialString + "\n");
                    sentSerial = true;
                } catch (err) {
                    console.error("❌ Serial Reset Command Error:", err);
                }
            }

            if (bleCharacteristic) {
                if (isWritingRef.current) {
                    console.warn("⚠️ BLE Busy, skipping reset command");
                    // If BLE is busy, we might need a retry mechanism, but for now, just skip.
                } else {
                    try {
                        isWritingRef.current = true;
                        const compactJson = JSON.stringify(allOffBlePayload);
                        console.log("📡 Sending BLE Reset Command (All Off):", compactJson);
                        const encoder = new TextEncoder();
                        await bleCharacteristic.writeValue(encoder.encode(compactJson));
                        console.log("✅ BLE Reset Command Sent Successfully");
                        sentBle = true;
                    } catch (err: any) {
                        console.error("❌ BLE Reset Command Error:", err);
                    } finally {
                        isWritingRef.current = false;
                    }
                }
            }

            // Signal to App.tsx that sending is complete, regardless of success
            if (sentSerial || sentBle || (!serialWriter && !bleCharacteristic)) {
                onResetSent();
                console.log("✅ Reset command processed by DeviceSimulator.");
            } else {
                console.warn("Reset command could not be sent to any connected device.");
            }
        };

        sendReset();
    }
  }, [isResetting, serialWriter, bleCharacteristic, onResetSent]);

  // A new analysis proposing a different track retires any generated clip that
  // was faded in for the previous round.
  useEffect(() => {
    if (requestedTrackRef.current !== sound.track) {
      requestedTrackRef.current = sound.track;
      setOverrideTrackSrc(null);
    }
  }, [sound.track]);

  // --- Audio Logic ---
  useEffect(() => {
    // React assigns element refs before effects run, so both channels exist by
    // now; point at channel A the first time through.
    if (!audioRef.current) audioRef.current = channelARef.current;
    if (!audioRef.current) return;

    const targetVolume = Number.isFinite(sound.volume) ? Math.max(0, Math.min(1, sound.volume)) : 0.5;
    audioRef.current.volume = enableSound ? targetVolume : 0;

    const targetSpeed = Number.isFinite(sound.playback_speed) ? Math.max(0.5, Math.min(2.0, sound.playback_speed)) : 1.0;
    audioRef.current.playbackRate = targetSpeed;

    const isExternal = sound.track.startsWith('http');
    // Use backend server (port 3001) for local files to ensure new downloads are accessible immediately
    // Fallback to relative path if backend is down is not handled here, assumes backend is running.
    // overrideTrackSrc (a generated clip already faded in) takes precedence.
    const trackPath = overrideTrackSrc
      || (isExternal ? sound.track : `http://localhost:3001/audios/${sound.track}`);

    const currentSrcPath = audioRef.current.getAttribute('src');
    if (currentSrcPath !== trackPath) {
        audioRef.current.src = trackPath;
        if (enableSound) {
            const playPromise = audioRef.current.play();
            if (playPromise !== undefined) {
                playPromise
                .then(() => {
                    setIsPlaying(true);
                    setAudioError(null);
                })
                .catch(error => {
                    console.warn("Autoplay prevented:", error);
                    setIsPlaying(false);
                });
            }
        }
    } else {
        if (enableSound && audioRef.current.paused) {
             const playPromise = audioRef.current.play();
             if (playPromise !== undefined) {
                 playPromise.then(() => setIsPlaying(true)).catch(() => setIsPlaying(false));
             }
        } else if (!enableSound && !audioRef.current.paused) {
            audioRef.current.pause();
            setIsPlaying(false);
        }
    }
    // Optimization: Use JSON.stringify to prevent unnecessary audio resets on render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(sound), enableSound, overrideTrackSrc]);

  // --- B2: crossfade to a late-arriving generated track ---------------------
  // Linear 2.5 s equal-gain fade between the two channels. Deliberately linear
  // rather than equal-power: the two tracks are uncorrelated ambiences, and the
  // failure mode that matters here is a momentary LOUD spot in the middle of
  // the fade, which an equal-power law would produce and a linear one will not.
  const crossfadeTo = (newSrc: string) => {
    const from = audioRef.current;
    const to = from === channelARef.current ? channelBRef.current : channelARef.current;
    if (!from || !to || !newSrc) return;
    if (from.getAttribute('src') === newSrc) return;

    if (crossfadeTimerRef.current !== null) {
      window.clearInterval(crossfadeTimerRef.current);
      crossfadeTimerRef.current = null;
    }

    const targetVolume = enableSound
      ? (Number.isFinite(sound.volume) ? Math.max(0, Math.min(1, sound.volume)) : 0.5)
      : 0;
    const startVolume = from.volume;

    to.src = newSrc;
    to.loop = true;
    to.volume = 0;
    to.playbackRate = from.playbackRate;

    // If the incoming media errors out mid-fade (404, decode failure) the fade
    // must be undone, not completed: completing it would fade the working
    // fallback track down to silence and leave nothing playing.
    const abort = () => {
      if (crossfadeTimerRef.current !== null) {
        window.clearInterval(crossfadeTimerRef.current);
        crossfadeTimerRef.current = null;
      }
      crossfadeAbortRef.current = null;
      to.pause();
      to.removeAttribute('src');
      from.volume = startVolume;
      if (enableSound && from.paused) from.play().catch(() => {});
    };
    crossfadeAbortRef.current = abort;

    const finish = () => {
      if (crossfadeTimerRef.current !== null) {
        window.clearInterval(crossfadeTimerRef.current);
        crossfadeTimerRef.current = null;
      }
      crossfadeAbortRef.current = null;
      from.pause();
      from.currentTime = 0;
      to.volume = targetVolume;
      audioRef.current = to;
      setOverrideTrackSrc(newSrc);
      setIsPlaying(!to.paused);
    };

    const startFade = () => {
      const startedAt = Date.now();
      crossfadeTimerRef.current = window.setInterval(() => {
        const progress = Math.min(1, (Date.now() - startedAt) / CROSSFADE_MS);
        from.volume = Math.max(0, startVolume * (1 - progress));
        to.volume = Math.max(0, targetVolume * progress);
        if (progress >= 1) finish();
      }, CROSSFADE_TICK_MS);
    };

    const playPromise = to.play();
    if (playPromise !== undefined) {
      playPromise.then(startFade).catch(error => {
        // Autoplay blocked, or the generated file is unreachable. Abandon the
        // swap silently and leave the fallback track exactly as it was — a
        // failed upgrade must never interrupt an experience in progress.
        console.warn('Crossfade aborted; keeping the current track.', error);
        abort();
      });
    } else {
      startFade();
    }
  };

  useEffect(() => {
    if (!crossfadeSrc) {
      // App.tsx clears the generated source at the start of every new analysis.
      // Retiring the override here (rather than only when the fallback track
      // name changes) closes the case where two consecutive rounds resolve to
      // the SAME fallback track for DIFFERENT categories — without this, round
      // one's generated clip would keep playing through round two.
      setOverrideTrackSrc(null);
      return;
    }
    if (crossfadeSrc === overrideTrackSrc) return;
    crossfadeTo(crossfadeSrc);
    // Only the arrival of a NEW generated source starts a fade; volume and rate
    // changes are handled by the main audio effect on whichever channel is live.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [crossfadeSrc]);

  useEffect(() => {
    return () => {
        if (crossfadeTimerRef.current !== null) {
            window.clearInterval(crossfadeTimerRef.current);
            crossfadeTimerRef.current = null;
        }
        [channelARef.current, channelBRef.current].forEach(element => {
            if (element) {
                element.pause();
                element.src = "";
            }
        });
    };
  }, []);

  // Removed dynamic <style> injection to prevent memory leaks

  const lightStyle: React.CSSProperties = {
    backgroundColor: enableLight ? light.color : '#e7e5e4',
    boxShadow: enableLight ? `0 0 ${light.brightness / 1.5}px ${light.color}40` : 'none',
    // Apply animation duration directly here. Class 'light-breathe' must be defined in global CSS.
    animationDuration: `${light.breath_cycle}s`,
  };

  const avgMotor = (wind.motor_max + wind.motor_min) / 2;
  const rotationDuration = Math.max(0.1, 2 - (avgMotor / 255) * 1.8);
  const windSpinStyle: React.CSSProperties = {
    animationDuration: `${rotationDuration}s`,
    animationPlayState: enableWind ? 'running' : 'paused',
  };

  const windBreatheStyle: React.CSSProperties = {
    animationName: 'custom-breathe',
    animationDuration: `${wind.motor_breath_cycle}s`,
    animationTimingFunction: 'ease-in-out',
    animationIterationCount: 'infinite',
    animationPlayState: enableWind ? 'running' : 'paused',
  };

  const OffOverlay = () => (
    <div className="absolute inset-0 flex items-center justify-center bg-white/70 backdrop-blur-[2px] rounded-3xl z-10 transition-all">
      <span className="text-stone-400 font-bold border-2 border-stone-200 px-4 py-1.5 rounded-full text-sm tracking-widest bg-white shadow-sm">{txt.off}</span>
    </div>
  );

  return (
    <div className="mt-8">
      {/* Two channels so a late-arriving generated track can crossfade in
          instead of cutting. Channel B stays silent and src-less unless a
          crossfade actually happens. */}
      <audio ref={channelARef} loop crossOrigin="anonymous" onError={() => setAudioError("Audio file not found")} />
      <audio
        ref={channelBRef}
        loop
        crossOrigin="anonymous"
        onError={() => crossfadeAbortRef.current?.()}
      />

      {/* Top Info Section: proposed sensory load & strategy */}
      <div className="bg-white/80 rounded-3xl border border-white/50 p-8 mb-8 shadow-sm flex flex-col md:flex-row items-center justify-between gap-10">

        {/* Proposed sensory-load visualization */}
        <div className="flex items-center gap-8">
            <div className="relative w-32 h-32 flex items-center justify-center">
            <svg className="w-full h-full transform -rotate-90">
                <circle cx="64" cy="64" r="56" stroke="#f5f5f4" strokeWidth="10" fill="transparent" />
                <circle
                cx="64"
                cy="64"
                r="56"
                stroke={accentColor}
                strokeWidth="10"
                fill="transparent"
                strokeLinecap="round"
                strokeDasharray={`${2 * Math.PI * 56}`}
                strokeDashoffset={`${2 * Math.PI * 56 * (1 - boundedSensoryLoad / 100)}`}
                className="transition-all duration-1000 ease-out"
                />
            </svg>
            <div className="absolute top-1/2 left-1/2 transform -translate-x-1/2 -translate-y-1/2 text-center">
                <span className="text-4xl font-black text-stone-700">{boundedSensoryLoad}</span>
            </div>
            </div>
            <div>
            <h3 className="text-stone-400 text-sm uppercase tracking-widest font-bold mb-2">{txt.stressLevel}</h3>
            <p className="text-2xl font-bold transition-colors duration-500" style={{ color: accentColor }}>
                {boundedSensoryLoad > 70
                  ? (language === 'zh' ? '较强' : 'High')
                  : boundedSensoryLoad > 30
                    ? (language === 'zh' ? '适中' : 'Moderate')
                    : (language === 'zh' ? '较低' : 'Low')}
            </p>
            </div>
        </div>

        <div className="h-px w-full md:w-px md:h-24 bg-stone-100"></div>

        {/* Strategy Badge */}
        <div className="text-center md:text-left flex-1">
            <h3 className="text-stone-400 text-sm uppercase tracking-widest font-bold mb-3">{txt.selectedStrategy}</h3>
            <span className="inline-block rounded-full border border-sky-100 bg-sky-50 px-8 py-3 text-lg font-bold text-sky-600 shadow-sm">
                {strategy}
            </span>
        </div>

        {/* Resend Device Button */}
        {(bleCharacteristic || serialWriter) && (
            <div className="flex flex-col items-center">
                <button
                    onClick={handleResend}
                    disabled={isWritingRef.current}
                    className={`px-6 py-3 rounded-full text-sm font-bold transition-all flex items-center gap-2 shadow-md ${
                        isWritingRef.current
                            ? 'bg-stone-200 text-stone-400 cursor-not-allowed'
                            : 'bg-indigo-500 hover:bg-indigo-600 text-white hover:shadow-lg transform hover:-translate-y-0.5'
                    }`}
                    title="Resend parameters to device"
                >
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                    </svg>
                    Resend Data
                </button>
                <span className="text-xs text-stone-400 mt-2">Re-sync parameters</span>
            </div>
        )}
      </div>

      {/* Devices Grid */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-8">

        {/* Light Device */}
        <div className={`relative bg-white/80 p-8 rounded-3xl border border-white/60 shadow-lg shadow-stone-200/40 flex flex-col items-center transition-all duration-300 ${!enableLight ? 'grayscale opacity-70' : ''}`}>
            {!enableLight && <OffOverlay />}
            <h4 className="text-stone-400 text-xs font-extrabold uppercase tracking-widest mb-8">{txt.deviceLight}</h4>
            <div className="relative w-40 h-40 flex items-center justify-center bg-stone-50 rounded-full border border-stone-100 shadow-inner">
            <div
                className={`w-28 h-28 rounded-full transition-all duration-1000 ${enableLight && light.effect === 'breathe' ? 'light-breathe' : ''}`}
                style={{
                ...lightStyle,
                opacity: enableLight ? (light.effect === 'solid' ? light.brightness / 255 : 1) : 0.5,
                animationName: enableLight && light.effect === 'flash' ? 'ping' : undefined
                }}
            />
            </div>
            <div className="mt-8 text-sm text-stone-600 w-full space-y-3">
            <div className="flex justify-between items-center bg-stone-50 p-3 rounded-xl border border-stone-100">
                <span className="font-semibold text-stone-500">{txt.color}</span>
                <div className="flex items-center gap-3">
                <span className="w-4 h-4 rounded-full border border-stone-200" style={{backgroundColor: light.color}}></span>
                <span className="font-mono font-bold text-stone-700">{light.color}</span>
                </div>
            </div>
            <div className="flex justify-between items-center px-2 pt-1">
                <span>{txt.brightness}</span> <span className="font-bold text-stone-700 text-base">{enableLight ? light.brightness : 0}</span>
            </div>
            <div className="flex justify-between items-center px-2">
                <span>{txt.effect}</span> <span className="capitalize font-bold text-stone-700 text-base">{light.effect}</span>
            </div>
            </div>
        </div>

        {/* Wind Device */}
        <div className={`relative bg-white/80 p-8 rounded-3xl border border-white/60 shadow-lg shadow-stone-200/40 flex flex-col items-center transition-all duration-300 ${!enableWind ? 'grayscale opacity-70' : ''}`}>
            {!enableWind && <OffOverlay />}
            <h4 className="text-stone-400 text-xs font-extrabold uppercase tracking-widest mb-8">{txt.deviceWind}</h4>
            <div className="relative w-40 h-40 flex items-center justify-center bg-stone-50 rounded-full border border-stone-100 shadow-inner">
            <div style={windBreatheStyle} className="flex items-center justify-center">
                <svg
                viewBox="0 0 24 24"
                className={`w-28 h-28 text-sky-400 ${enableWind ? 'animate-spin-custom' : ''}`}
                style={windSpinStyle}
                fill="currentColor"
                >
                <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 18c-4.41 0-8-3.59-8-8s3.59-8 8-8 8 3.59 8 8-3.59 8 8-8zm0-14c-3.31 0-6 2.69-6 6s2.69 6 6 6 6-2.69 6-6-2.69-6-6-6zm0 10c-2.21 0-4-1.79-4-4s1.79-4 4-4 4 1.79 4 4-1.79 4-4 4z"/>
                <path d="M12 12m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0" fill="none" />
                <path d="M12 6V4m0 14v-2M6 12H4m14 0h-2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="text-stone-300" />
                </svg>
            </div>
            </div>
            <div className="mt-8 text-sm text-stone-600 w-full space-y-3">
            <div className="flex justify-between items-center px-2">
                <span>{txt.range}</span> <span className="font-bold text-stone-700 text-base">{wind.motor_min}-{wind.motor_max}</span>
            </div>
            <div className="flex justify-between items-center px-2">
                <span>{txt.cycle}</span> <span className="font-bold text-stone-700 text-base">{wind.motor_breath_cycle}s</span>
            </div>
            <div className="w-full bg-stone-100 h-3 mt-2 rounded-full overflow-hidden">
                <div className={`bg-sky-400 h-full rounded-full transition-all duration-700 ${!enableWind ? 'w-0' : ''}`} style={{ width: enableWind ? `${(avgMotor / 255) * 100}%` : '0%' }}></div>
            </div>
            </div>
        </div>

        {/* Sound Device */}
        <div className={`relative bg-white/80 p-8 rounded-3xl border border-white/60 shadow-lg shadow-stone-200/40 flex flex-col items-center transition-all duration-300 ${!enableSound ? 'grayscale opacity-70' : ''}`}>
            {!enableSound && <OffOverlay />}
            <h4 className="text-stone-400 text-xs font-extrabold uppercase tracking-widest mb-8">{txt.deviceSound}</h4>
            <div className="relative w-40 h-40 flex flex-col items-center justify-center bg-gradient-to-br from-indigo-50 to-purple-50 rounded-full border border-indigo-100 shadow-inner">
            <div className="flex space-x-2 items-end h-14 mb-3">
                {[1,2,3,4,5].map((i) => (
                    <div
                    key={i}
                    className={`w-2 bg-indigo-400 rounded-t-md ${enableSound && isPlaying ? 'animate-pulse' : ''}`}
                    style={{
                        height: enableSound && isPlaying ? `${Math.random() * 32 + 16}px` : '4px',
                        animationDuration: `${0.5 + Math.random()}s`,
                        opacity: enableSound ? 0.8 : 0.2
                    }}
                    />
                ))}
            </div>
            <span className="text-xs font-bold uppercase text-indigo-400 tracking-wider">
                {audioError ? 'Error' : (enableSound && isPlaying ? txt.playing : 'Ready')}
            </span>
            </div>

            {enableSound && !isPlaying && !audioError && (
                <button
                    onClick={() => audioRef.current?.play().then(() => setIsPlaying(true)).catch(e => console.log(e))}
                    className="absolute top-[110px] left-1/2 transform -translate-x-1/2 w-14 h-14 bg-white text-indigo-500 rounded-full flex items-center justify-center hover:scale-105 transition-all shadow-lg border border-indigo-100 z-20"
                >
                    <svg className="w-6 h-6 ml-1" fill="currentColor" viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>
                </button>
            )}

            <div className="mt-8 text-sm text-stone-600 w-full space-y-3">
            <div className="flex justify-between items-center mb-1 bg-stone-50 p-3 rounded-xl border border-stone-100">
                <span className="font-bold text-stone-700 truncate w-28" title={sound.track}>{enableSound ? sound.track : '-'}</span>
                <span className="px-2 py-0.5 bg-indigo-100 text-indigo-600 font-bold rounded text-xs">{sound.playback_speed.toFixed(1)}x</span>
            </div>
            <div className="flex items-center space-x-3 px-1 pt-1">
                <span className="text-stone-500 font-medium">{txt.vol}</span>
                <div className="flex-1 bg-stone-100 h-3 rounded-full overflow-hidden">
                <div className={`bg-indigo-400 h-full rounded-full transition-all ${!enableSound ? 'w-0' : ''}`} style={{ width: enableSound ? `${sound.volume * 100}%` : '0%' }}></div>
                </div>
                <span className="font-bold text-stone-700 w-10 text-right">{enableSound ? (sound.volume * 100).toFixed(0) : 0}%</span>
            </div>
            {audioError && <div className="text-rose-500 text-xs mt-1 text-center font-bold bg-rose-50 rounded py-1">{audioError}</div>}
            </div>
        </div>

      </div>
    </div>
  );
};

export default DeviceSimulator;
