
import { Language } from '../types';

export const t = {
  en: {
    title: "SoftLanding",
    contextData: "Context & Data",
    export: "Export",
    import: "Import",
    inputModeLabel: "Input Scheme",
    inputModeHrv: "PPG-derived PRV + Narrative",
    inputModeNarrative: "Narrative Only",
    inputModeHrvHelp: "Compare a prospective 60-second pre-narrative quiet reference with a separate 60-second post-narrative PPG-derived PRV window; physiology is descriptive, not an emotion label.",
    inputModeNarrativeHelp: "Interpret only what you describe. The result will not contain physiological analysis.",
    narrativeOnlyNotice: "Narrative-only mode: physiology is neither sent nor referenced in the explanation.",
    hrvLabel: "Live PPG-derived PRV",
    hrvHelp: "Collect two separate quiet 60-second windows. Do not speak or type during either window.",
    physiologyIdle: "Waiting for integrated UNO data",
    physiologyLoading: "Receiving or recording live physiology...",
    physiologyReady: "Live physiology ready",
    physiologyError: "Live physiology could not be read",
    baselineReady: "Pre-narrative reference saved",
    baselineHelp: "Start before describing the event. The system prospectively records 60 seconds and freezes the window automatically.",
    heartRate: "Heart Rate",
    rmssd: "RMSSD",
    ibi: "IBI",
    simulated: "Simulation data",
    hardware: "Hardware data",
    // 困境二: guided reflection scaffold
    narrativeSectionTitle: "Guided Reflection",
    narrativeSectionHint: "Move through the boxes at your own pace. There are no wrong answers — a sentence or two per box is plenty.",
    narrativeSituateTitle: "1. What happened",
    narrativeSituatePrompt: "In a few sentences, what happened? Where were you, who was involved, and what was at stake for you?",
    narrativeNamingTitle: "2. Name the emotions",
    narrativeNamingPrompt: "What emotions came up — name as many as you can (anxious, embarrassed, angry, helpless…). Which was strongest?",
    narrativeReframeTitle: "3. Step back & reframe",
    narrativeReframePrompt: "Describe it as an outside observer watching yourself (use your name or 'they/she/he'). From that distance, is there another way to see what happened or why?",
    narrativeMeaningTitle: "4. Control & meaning",
    narrativeMeaningPrompt: "What part is in your control, what isn't, and what's one thing you could do or take from it? What does this mean for you going forward?",
    narrativeRetellTitle: "5. Retell it (optional)",
    narrativeRetellPrompt: "In one or two sentences, tell the whole story start to finish.",
    // Continuous reflection physiology status
    reflectionCaptureTitle: "3. Reflection physiology (captured while you narrate)",
    reflectionCaptureWaitingBaseline: "Complete the pre-narrative quiet reference first. Reflection physiology then records automatically the moment you start narrating.",
    reflectionCaptureIdle: "Start writing or speaking in any box above and reflection physiology begins recording continuously — no separate start/stop.",
    reflectionCaptureActive: "Recording continuously during narration. It will be frozen automatically when you press Generate.",
    reflectionCaptureShortWarn: "Reflection is shorter than the recommended 2 minutes; the result is still generated but the physiological comparison is less reliable.",
    // Unified capture indicator, shown in all three phases. Display only — it
    // never changes what is captured, when, or what is sent.
    captureIndicatorLabel: "Heartbeat recording",
    captureRecording: "Recording heartbeat intervals",
    captureWaiting: "Not recording yet",
    captureDone: "Recording for this phase has ended",
    captureDisconnected: "Not connected",
    captureDisconnectedHint: "Heartbeat intervals are recorded once the serial sensor is connected.",
    // Shown in the persistent indicator INSTEAD of a count while no phase is
    // recording. The only number available there is the whole session's running
    // total, which reads as a per-phase count next to "Not recording yet".
    captureConnectedIdle: "Sensor connected",
    capturePhaseBaseline: "Phase 1 · Pre-narrative quiet reference",
    capturePhaseReflection: "Phase 2 · Narration & reflection",
    capturePhaseSettling: "Phase 3 · Ambience experience",
    captureBeatsUnit: "intervals",
    captureElapsedLabel: "elapsed",
    captureNote: "The system only records the time between your heartbeats. Nothing is interpreted in real time.",
    selfReportTitle: "Optional direct self-report",
    selfReportEnable: "Add valence and arousal ratings",
    selfReportHelp: "Your 1–7 ratings take priority over activation inferred from prose and remain separate from PPG-derived PRV.",
    // The scale is 7 points and is NOT the Self-Assessment Manikin. SAM (Bradley
    // & Lang 1994) is a 9-point PICTORIAL scale; these are two numeric sliders
    // with word anchors and no figures. The evidence catalog entry
    // SELF-REPORT-SAM-1994 is cited as the source of the valence/arousal
    // dimensions only, which is what this note has to make unambiguous — calling
    // it "SAM" would claim a validated instrument that is not what ran here.
    selfReportScaleNote: "Two 7-point sliders, 1 to 7, whole numbers only. This is a SAM-derived dimensional rating, not the Self-Assessment Manikin itself: SAM is a validated 9-point pictorial scale, and only its valence/arousal dimensions are borrowed here. Ratings from the two are not interchangeable.",
    selfReportInstrumentLabel: "recorded as",
    valence: "Valence",
    valenceLow: "Unpleasant",
    valenceHigh: "Pleasant",
    arousal: "Arousal",
    arousalLow: "Calm",
    arousalHigh: "Activated",
    outputPreferences: "Output Preferences",
    activeDevices: "Active Devices",
    soothingColors: "Soothing Palette",
    paletteHelp: "Choose the exact HEX colors at both ends of the soothing gradient.",
    paletteLow: "Color 1",
    paletteHigh: "Color 2",
    hexCode: "HEX color",
    hardwareLimits: "Hardware Limits",
    motorRange: "Motor Speed Range",
    brightnessRange: "Light Brightness Range",
    volumeRange: "Sound Volume Range",
    min: "Min",
    max: "Max",
    rangeAxis: "Acceptable range · 0–255",
    currentOutput: "Current output",
    breathCycle: "Breath Cycle (Speed)",
    breathCycleHelp: "Manual override: symmetric inhale = exhale",
    breathOverride: "Manual override",
    breathOverrideHelp: "Off: pace follows your within-subject physiology",
    aiLearned: "Recorded Explicit Preferences",
    aiLearnedHelp: "Only user-stated evidence is recorded",
    aiLearnedPlaceholder: "Explicit current-session preferences will appear here after analysis...",
    userInstructionsLabel: "User Subjective Instructions", // New
    userInstructionsPlaceholder: "e.g., 'I prefer calming blue lights.' or 'Avoid sudden changes.'", // New
    // R5: the "Max 200 chars." claim was never enforced anywhere (no maxLength, no
    // server-side truncation) and would be wrong now that voice transcripts are
    // appended here. Take as long as you need instead of silently truncating.
    userInstructionsHelp: "This helps the system understand what you are asking for. Type or use the microphone — take as much space as you need.", // New
    btnAnalyze: "Generate Ambience",
    btnAnalyzing: "Analyzing...",
    btnReset: "Reset All", // New
    stressLevel: "Ambience intensity",
    selectedStrategy: "Selected Strategy",
    hideExpl: "Hide Logic Explanation",
    whyResult: "View System Logic",
    adjustNegotiate: "Adjust & Negotiate Result",
    ready: "Ready to Analyze",
    readyDesc: "Connect the integrated UNO, capture the pre-narrative quiet reference, and then describe the event on the left.",
    readyDescNarrative: "Describe the stressful event on the left. This mode uses only your narrative.",
    // Toggles
    toggleSidebar: "Toggle Sidebar",
    toggleSimulator: "Device Simulator",
    // Components
    deviceLight: "Smart Light",
    deviceWind: "Air Control",
    deviceSound: "Soundscape",
    off: "OFF",
    playing: "Playing",
    range: "Range",
    cycle: "Cycle",
    color: "Color",
    brightness: "Brightness",
    effect: "Effect",
    vol: "Vol",
    expl1Narrative: "1. Narrative Interpretation",
    negTitle: "Parameter Control",
    // R4: the free-text wish box is now the primary control.
    desiredEnvLabel: "Describe your desired settling environment",
    // R5: open reference questions for the wish box — deliberately phrased as
    // dimensions to consider, never as named presets, so nothing steers the
    // participant toward a particular environment.
    desiredEnvPrompt: "Say it however it comes to you. You might touch on: the light and colour around you; what you would like to hear, and what you would rather not; whether you want air moving over your skin or complete stillness; whether the pace should be slow or a little more alive; anything you would rather avoid; and how you would like to be kept company while you settle. Skip whatever does not apply.",
    desiredEnvPlaceholder: "In your own words, what would help you settle? e.g., 'a warm dim room with soft rain,' 'calm blue light and ocean waves,' 'please, no sudden changes'...",
    advancedLabel: "Advanced controls (manual sliders)",
    // R4: plain-language settling summary card.
    summaryTitle: "Your settling summary",
    summaryBodyHeading: "Body state",
    summaryEnvHeading: "Environment & why",
    summaryTradeoffHeading: "Trade-offs & substitutions",
    summaryAuditToggle: "Technical audit (advanced)",
    // Auto, read-only post-session recovery card (settling vs reflection contrast).
    recoveryCardTitle: "After the session: your body …",
    // --- ending the experience on purpose, and the report that follows --------
    // Before this existed the only ways out of a running experience were letting
    // the countdown run to zero and the emergency stop, so "I am done, show me
    // the report" had to be expressed as either waiting or an emergency.
    btnEndExperience: "End the experience and show my report",
    btnEndExperienceHint: "Stops light, airflow and sound now, closes the recording, and opens the full report for this round.",
    experienceEndedByUser: "You ended the ambience experience.",
    reportTitle: "Your report for this round",
    reportLead: "Everything below describes the round you just sat through: what was recorded, what you said, how the environment was decided, and what any of it rests on. Nothing here changed any setting — the experience is already over.",

    // --- summary v2: four sections, source-labelled, two independent chains ---
    // Shared shell + source labels. Every checkable statement in the view carries
    // one of the four labels below, so a participant can tell a quotation of
    // their own words from a number the device computed from a stored constant.
    sumViewTitle: "What happened this round",
    sumViewSubtitle: "Four questions, in order: what was recorded, what you said, how the environment was decided, and what any of it rests on.",
    sumSourceLegend: "Where each line comes from",
    sumSourceWords: "from your words",
    sumSourceComputed: "computed locally",
    sumSourcePreset: "preset constant",
    sumSourceNotUsed: "not used",
    sumSourceWordsHint: "Quoted from what you wrote or said, and checked back against it word for word.",
    sumSourceComputedHint: "Calculated on this machine from the intervals the sensor recorded. Nothing was sent anywhere.",
    sumSourcePresetHint: "A fixed number stored in the system's knowledge base. It is the same for everyone.",
    sumSourceNotUsedHint: "This path existed but changed nothing this round.",
    sumConfirmQuestion: "Does this match how you feel and what you need right now?",
    sumConfirmYes: "Yes, it matches",
    sumConfirmNo: "No, adjust it",

    // Section 1 — description only. No claim about what any number means.
    sumSec1Title: "What your body recorded",
    sumSec1Lead: "Three stretches of recording, and nothing but the numbers from them.",
    sumSec1NoPhysiology: "No heartbeat intervals were recorded this round, so this section is empty.",
    sumPhaseBaseline: "Baseline",
    sumPhaseReflection: "While you were reflecting",
    sumPhaseSettling: "While you experienced the environment",
    sumPhaseBaselineHint: "the stretch right after you sat down and put the device on",
    sumPhaseSettlingMissing: "Not recorded yet — this stretch only exists after you have actually sat through the environment. It is filled in on the report you get afterwards.",
    sumPhaseSettlingUnavailable: "This stretch was too short to summarise, so it is left out rather than estimated.",
    sumMetricHr: "Heart rate",
    sumMetricRmssd: "RMSSD",
    sumMetricSdnn: "SDNN",
    sumMetricWindows: "windows",
    sumMetricDuration: "duration",
    sumMetricIntervals: "intervals",
    sumMetricCorrected: "corrected beats",
    sumMetricSdnnShort: "not reported — needs at least 120 s",
    sumSec1ContrastHeading: "The comparison the system actually made",
    sumSec1ContrastArousal: "While reflecting, compared with baseline",
    sumSec1ContrastRecovery: "While experiencing the environment, compared with reflecting",
    sumSec1ContrastNone: "Not available this round.",
    // --- settling window provenance (post-experience report only) -------------
    // Printed so that a buffer which survived across two experiences is visible
    // rather than silent. See SettlingWindowNote in ExplanationView.tsx.
    sumSec1WindowHeading: "Exactly which stretch this is",
    sumSec1WindowMissing: "No experience stretch was open this round, so there is no start or end time to show.",
    // Halved on purpose. The second half — what to do if the times do not match
    // your memory — moved into the collapsible boundary block as Caveat 3, so
    // nothing is lost and the line under the clock times stays one line.
    sumSec1WindowWhy: "These are the real clock times the recording started and stopped. You can check them against what you remember.",
    sumSec1WindowOverlong: "This stretch is longer than a single experience can last. That means the recording most likely began during an earlier experience and kept running through this one, so the numbers above mix two sittings together. Read them as two sittings, not one.",
    // --- why there is no comparison, when there is none -----------------------
    sumRecoveryUnavailTitle: "No comparison was made for this stretch",
    sumRecoveryUnavailCode: "recorded reason",
    sumRecoveryUnavailNotHrv: "This round ran in narrative-only mode, so no heartbeat intervals were recorded at any point. There is nothing to compare, and nothing was expected — this is not a failure.",
    sumRecoveryUnavailBaseline: "The quiet reference stretch at the beginning did not collect enough usable heartbeats, so there is no reference to measure anything against. Whatever was recorded during the experience was still saved in full; it simply cannot be turned into a comparison.",
    sumRecoveryUnavailReflection: "The stretch recorded while you were narrating did not collect enough usable heartbeats, so there is no \"before\" side to the comparison. Whatever was recorded during the experience was still saved in full.",
    sumRecoveryUnavailSettling: "The experience stretch was too short: too few usable heartbeats were recorded before it ended. Everything that was recorded is saved in full, but a stretch this short cannot be summarised without inventing precision it does not have, so nothing is shown rather than something rough.",
    sumRecoveryUnavailRequest: "The comparison is computed on this machine, and that computation could not be reached this time. Nothing is wrong with your recording: the raw intervals are saved, and the comparison can be recomputed from the saved file later.",
    sumRecoveryUnavailDiscarded: "This experience stretch was cleared before any comparison was made — that happens when a new environment is generated, the input mode is switched, or the session is reset while an experience was still open. The raw intervals were archived before being cleared, so nothing was lost; they just never became a comparison.",
    sumRecoveryEndedUser: "You ended this experience yourself before the countdown finished, which is the most common reason a stretch comes out too short.",
    sumRecoveryEndedStopped: "The emergency stop was pressed, which ended the recording early.",
    // The boundary notes the section must always carry. They are collapsed
    // behind sumSec1CaveatsToggle rather than stacked open above the numbers:
    // not one word is cut, but the section no longer opens by disclaiming
    // itself. Caveat 1 is also the only remaining home of the baseline-confound
    // point, which used to be repeated in every branch of the settling body.
    sumSec1CaveatsToggle: "Where these numbers stop (expand)",
    sumSec1Caveat1Title: "The baseline is not a resting state",
    sumSec1Caveat1Body: "The baseline was taken in the minutes right after you sat down and put the device on. That stretch tends to run high for ordinary reasons — you had just moved, just been handled, just started paying attention to a sensor. So \"lower than baseline while narrating\" has a mundane explanation available, and it is not evidence that you relaxed.",
    sumSec1Caveat2Title: "The z values are not a significance test",
    sumSec1Caveat2Body: "Each z above is computed from a handful of 60-second windows that overlap each other by 50% — the exact count per stretch is printed above. Overlapping windows are not independent observations. This is a rough internal comparison inside a prototype, used to decide one setting. It is not a statistical test, and it does not say any difference is real.",
    // Relocated from sumSec1WindowWhy, verbatim in substance.
    sumSec1Caveat3Title: "If those times do not match what you remember",
    sumSec1Caveat3Body: "If the start and end times above do not look like the stretch you just sat through, the numbers here are describing something else and should not be read as your experience.",

    // Section 2 — what you said, and what the system took from it.
    sumSec2Title: "What you said, and what the system heard",
    sumSec2EmotionsHeading: "The feelings you named",
    sumSec2EmotionsNone: "The system found no feeling word it could quote back to you word for word, so it recorded none rather than guessing.",
    sumSec2QuoteLabel: "your words",
    sumSec2EmotionCap: "The system keeps at most five quoted feelings per round. You named at least that many, so this list may be shorter than what you actually said.",
    sumSec2ActivationHeading: "How worked up you were",
    // The rewritten paragraph. The old wording read as "none of what you said
    // counted", which is not what the field means.
    sumSec2ActivationBlank: "You said clearly what you felt — everything above. What this round has no record of is how worked up you were at the time: you did not say it in so many words (something like \"I was really tense\" or \"my heart was racing\"), and you did not move the self-rating slider. So this one is left blank.",
    sumSec2ActivationStated: "You did say this in so many words, and the quote is below.",
    sumSec2ActivationSelfReport: "You moved the self-rating slider, and that rating takes priority over anything inferred from your prose.",
    sumSec2FusionHeading: "How the two kinds of evidence were compared",
    // The real meaning of `mixed_or_ambiguous` under resolution_reason ===
    // 'activation_unstated': nothing to compare, NOT two things that disagree.
    sumSec2FusionUnstated: "The system marked this round \"mixed_or_ambiguous\". That label means there was nothing to compare — you never stated a level of activation, so there is no second statement to hold against the recording. It does not mean your words and your body contradicted each other.",
    // Conclusion first, hedge after, in both branches: the finding is the point
    // of the sentence and the caveat is a clause, not the frame.
    sumSec2FusionConflict: "What you stated and what the recording moved toward point in opposite directions — what you said and what the recording caught are not the same thing. Both are kept; neither overrides the other, and the system draws no conclusion from the pair.",
    sumSec2FusionConverging: "What you stated and what the recording moved toward point the same way — what you said and what the recording caught are the same thing. (Both are rough measures; agreeing does not make either one right.)",
    sumSec2FusionNoPhysiology: "Only your words were used this round; there is no second stream to compare against.",
    sumSec2FusionInsufficient: "The recording was not reliable enough to compare against, so only your words were used.",
    sumSec2FusionIndeterminate: "The recording gave no clear direction this round, so there was nothing to compare your statement against.",
    // v6 status `stated_activation_without_bodily_change`. Constraints on this
    // string: state both observations, rank neither as the correct one, call it
    // neither a conflict nor an error nor an anomaly, and name the ordinary
    // reasons a window can look like this — so the reading "the recording proves
    // you were wrong about yourself" is closed off explicitly.
    sumSec2FusionStatedWithoutBodily: "How worked up you reported being is stronger than the change the recording picked up. You reported a moderate-to-high level; the recording stayed inside its own baseline range and did not move far enough, in either direction, to count as a change. Both are kept exactly as they are. This is an ordinary shape, not an odd one: a short or noisy window looks like this, and so does a real change that this kind of recording is not sensitive to. Neither of the two is being treated as the correct one.",
    // v6: `low` + a recording that did not move. Same status as low + moved-calmer,
    // but the evidence is an absence, and the wording has to say so.
    sumSec2FusionLowNoChange: "You reported a low level of activation, and the recording did not leave its baseline range. The two do not point in opposite directions. But nothing moving is not the same as evidence of calm — it only means no change large enough to register was found.",

    // Section 3 — two independent chains.
    sumSec3Title: "How this environment was decided",
    sumSec3Lead: "Two separate paths. They do not feed into each other, and only one of them can touch more than a single setting.",
    sumSec3ChainATitle: "Path A · your words → an atmosphere preset → a fixed formula → colour, brightness, airflow, volume",
    sumSec3ChainBTitle: "Path B · your recorded intervals → the breathing pace",
    sumSec3ChainBOnly: "The breathing pace is the only setting this path can reach.",
    sumSec3ChainActive: "used this round",
    sumSec3ChainInactive: "changed nothing this round",
    sumSec3PresetPicked: "Your words picked the preset",
    sumSec3PresetDefault: "No phrase of yours picked a preset, so the neutral default was used",
    // The two sentences this whole redesign exists for.
    sumSec3PhysNoEffect: "This round, your body data changed none of the environment settings.",
    sumSec3PhysDidEffect: "This round, your body data set one thing: the breathing pace.",
    sumSec3PhysNeverReads: "Colour, brightness, airflow, volume and playback speed never read your body data — not this round, not in any round. There is no code path from the recording to any of them.",
    sumSec3ReasonHeading: "Why",
    sumSec3OutputsHeading: "Every setting, and what decided it",
    sumOutLightColor: "Light colour",
    sumOutLightBrightness: "Brightness",
    sumOutWindRange: "Airflow",
    sumOutSoundTrack: "Soundtrack",
    sumOutSoundVolume: "Volume",
    sumOutPlaybackSpeed: "Playback speed",
    sumOutBreathPacer: "Breathing pace",
    sumDriverNarrative: "your words",
    sumDriverPhysiology: "your recorded intervals",
    sumDriverPreset: "preset constant",
    sumDriverUserBound: "your own setting",
    sumDriverDefault: "default, nothing selected it",
    // A0. Two labels, not one. The app used to say "the range you set" for
    // bounds no participant had ever touched: they arrive from the shipped
    // defaults and the sliders that could change them are hidden. The view picks
    // by link.bounds_source, so the sentence can only claim what actually
    // happened.
    sumBoundsLabel: "kept inside the system's default safety range",
    sumBoundsLabelUser: "kept inside the range you set",
    sumBoundsHintDefault: "You did not choose these limits. They are the safety range this prototype ships with.",
    sumBoundsHintUser: "These limits differ from the shipped defaults, so they were adjusted for this session.",
    sumBoundsLabelUnknown: "kept inside this range",
    sumBoundsHintUnknown: "This session was saved before provenance tracking existed, so whether these limits were adjusted is unknown.",

    // A4 — the "your words → what they changed" table.
    sumSec3InputMapHeading: "Your words, and what they changed",
    sumSec3InputMapLead: "One row per setting. Where your own wording decided something, the exact fragment is quoted. Where it did not, the row says what decided it instead.",
    sumSec3InputMapColParam: "Setting",
    sumSec3InputMapColSource: "Decided by",
    sumSec3InputMapColQuote: "From your words",
    sumSec3InputMapFromPreset: "From the preset, not from your words.",
    sumSec3InputMapFromPhysiology: "From your recorded intervals, not from your words.",
    sumSec3InputMapFromSetting: "From a setting or an explicit avoidance, not from a wish.",
    sumSec3InputMapFromDefault: "Nothing you said reached this. It is a default.",

    // Section 4 — what any of this rests on.
    sumSec4Title: "What these choices rest on",
    sumSec4Toggle: "Show the reasoning and the sources",
    sumSec4RationaleEffect: "Why these values",
    sumSec4RationaleScene: "Which environmental archetype",
    sumSec4Citations: "Sources cited this round",
    sumSec4Supports: "supports",
    sumSec4Caveat: "These sources motivate a cautious design prior. They are not evidence that this particular combination of light, sound and airflow does anything for you.",
    sumSec4None: "No source was recorded for this round.",

    // Technical audit additions.
    sumAuditPresetResolution: "preset resolution",
    sumAuditFusionReason: "fusion resolution reason",
    sumAuditPhysInfluence: "physiology influence",
    sumAuditCausalChain: "causal chain",

    btnRegen: "Re-generate Output",
    btnRegenerating: "Re-generating...",
    btnConfirm: "Confirm & Save Result",
    voiceListening: "Listening...",
    voiceProcessing: "Transcribing faithfully...",
    voiceError: "Mic Error",
    // Voice Overlay
    voiceRecording: "Recording in progress...",
    voiceTapToStop: "Tap to Finish",
    voiceGuideContext: "Please take a deep breath. To help the AI understand you better, try to speak for about 3 minutes.\n\nSuggested Structure:\n1. The Trigger: What exactly happened?\n2. Body Scan: How does your body feel? (Fast heart rate, shallow breath, tension?)\n3. Emotions: Name your feelings (Anxiety, Anger, Overwhelmed?).",
    voiceGuideContextOnly: "Describe the stressful event in your own words.\n\nSuggested Structure:\n1. What happened?\n2. What thoughts and emotions came up?\n3. What kind of support or atmosphere would help now?",
    voiceGuideFeedback: "Describe what you want to change specifically (e.g., 'The light is too bright', 'I want calmer music').",
    // Memory Bank
    memTitle: "Explicit Preference Record",
    memDesc: "This record contains user-stated preferences only; it does not infer hidden traits.",
    memNew: "New Explicit Record",
    memEmpty: "No explicit preference has been recorded yet."
  },
  zh: {
    title: "SoftLanding",
    contextData: "情境与数据",
    export: "导出配置",
    import: "导入配置",
    inputModeLabel: "输入方案",
    inputModeHrv: "PPG 派生 PRV + 事件叙述",
    inputModeNarrative: "仅事件叙述",
    inputModeHrvHelp: "比较前瞻采集的 60 秒叙述前安静参考与独立的 60 秒叙述后 PPG 派生 PRV 窗口；生理信号只作描述，不直接贴情绪标签。",
    inputModeNarrativeHelp: "只解读你描述的内容，结果不会包含生理信息分析。",
    narrativeOnlyNotice: "仅叙述模式：系统不会发送生理数据，也不会在解释中引用生理信息。",
    hrvLabel: "实时 PPG 派生 PRV",
    hrvHelp: "请分别完成两个安静的 60 秒窗口；两个窗口内都不要说话或打字。",
    physiologyIdle: "等待一体化 UNO 生理数据",
    physiologyLoading: "正在接收或记录实时生理数据……",
    physiologyReady: "实时生理数据已就绪",
    physiologyError: "无法读取实时生理数据",
    baselineReady: "叙述前安静参考已保存",
    baselineHelp: "请在描述事件之前开始。系统只收集点击之后的 60 秒数据，达标后自动冻结。",
    heartRate: "心率",
    rmssd: "RMSSD",
    ibi: "IBI",
    simulated: "模拟数据",
    hardware: "硬件数据",
    // 困境二：引导式反思脚手架
    narrativeSectionTitle: "引导式反思",
    narrativeSectionHint: "按自己的节奏依次填写，没有标准答案——每个框写一两句就够了。",
    narrativeSituateTitle: "1. 发生了什么",
    narrativeSituatePrompt: "简单说说发生了什么？你在哪、和谁、当时对你来说什么最重要（什么受到了威胁）？",
    narrativeNamingTitle: "2. 命名情绪",
    narrativeNamingPrompt: "当时冒出了哪些情绪？尽量多列几个（焦虑、尴尬、愤怒、无力……），哪个最强？",
    narrativeReframeTitle: "3. 退一步，换个角度",
    narrativeReframePrompt: "像一个旁观者一样、用你的名字或'他/她'来描述刚才那个你。从这个距离看，有没有另一种理解事情或原因的方式？",
    narrativeMeaningTitle: "4. 掌控与意义",
    narrativeMeaningPrompt: "这件事里哪部分在你掌控中、哪部分不在？你能做的一件小事是什么？这段经历对往后的你意味着什么？",
    narrativeRetellTitle: "5. 再讲一遍（可选）",
    narrativeRetellPrompt: "用一两句话，把整件事从头到尾再讲一遍。",
    // 连续反思生理采集状态
    reflectionCaptureTitle: "3. 反思阶段生理数据（叙述时自动采集）",
    reflectionCaptureWaitingBaseline: "请先完成叙述前安静参考。之后你一开始叙述，反思阶段生理数据便会自动、连续地记录。",
    reflectionCaptureIdle: "在上面任意引导框中开始书写或说话，反思阶段生理数据即开始连续记录——无需单独开始/停止。",
    reflectionCaptureActive: "正在随叙述连续记录，按下“生成”时会自动冻结。",
    reflectionCaptureShortWarn: "反思时长不足建议的 2 分钟；结果仍会生成，但生理对比的可靠性较低。",
    // 统一的采集指示（三个阶段都显示）。只负责显示，不改变采集内容与时机。
    captureIndicatorLabel: "心跳记录",
    captureRecording: "正在记录心跳间隔",
    captureWaiting: "尚未开始记录",
    captureDone: "本阶段记录已结束",
    captureDisconnected: "未连接",
    captureDisconnectedHint: "连接串口传感器后，系统才会记录心跳间隔。",
    // 待机时代替计数显示。那里唯一拿得到的数字是整场会话的累计间期数，
    // 和「尚未开始记录」并排会被读成本阶段的计数。
    captureConnectedIdle: "传感器已连接",
    capturePhaseBaseline: "阶段 1 · 叙述前安静参考",
    capturePhaseReflection: "阶段 2 · 叙述与反思",
    capturePhaseSettling: "阶段 3 · 环境体验",
    captureBeatsUnit: "个心跳间期",
    captureElapsedLabel: "已记录",
    captureNote: "系统只记录心跳之间的时间间隔，不会实时判读。",
    selfReportTitle: "可选：直接情绪维度自评",
    selfReportEnable: "填写效价与唤醒度",
    selfReportHelp: "你填写的 1–7 评分优先于从文字中提取的唤醒度，并与 PPG 派生 PRV 分开呈现。",
    // 这是 7 点量表，且不是 SAM 本身。SAM（Bradley & Lang 1994）是 9 点的图形
    // 量表；这里只有两条带文字锚点、没有任何图形的数值滑杆。证据库条目
    // SELF-REPORT-SAM-1994 仅作为效价/唤醒两个维度的来源被引用——把这里叫作
    // "SAM"等于声称使用了一个并未真正使用的、已验证的工具。
    selfReportScaleNote: "两条 7 点滑杆，1 到 7，只取整数。这是从 SAM 衍生出的维度自评，不是 SAM 本身：SAM 是经过验证的 9 点图形量表，这里只借用它的效价／唤醒两个维度。两者的评分不可互换。",
    selfReportInstrumentLabel: "记录为",
    valence: "效价",
    valenceLow: "不愉快",
    valenceHigh: "愉快",
    arousal: "唤醒度",
    arousalLow: "平静",
    arousalHigh: "激活",
    outputPreferences: "输出偏好设置",
    activeDevices: "启用设备",
    soothingColors: "安抚色系",
    paletteHelp: "自主设置安抚渐变两端的精确颜色（HEX）",
    paletteLow: "颜色 1",
    paletteHigh: "颜色 2",
    hexCode: "HEX 色值",
    hardwareLimits: "硬件限制",
    motorRange: "电机转速接受范围",
    brightnessRange: "灯光亮度接受范围",
    volumeRange: "音量接受范围",
    min: "最小",
    max: "最大",
    rangeAxis: "可接受范围 · 0–255",
    currentOutput: "当前输出",
    breathCycle: "呼吸频率 (速度)",
    breathCycleHelp: "手动覆盖：吸气与呼气对称等长",
    breathOverride: "手动覆盖",
    breathOverrideHelp: "关闭时：节律跟随你的被试内生理对比",
    aiLearned: "已记录的明确偏好",
    aiLearnedHelp: "只记录有用户原话证据的偏好",
    aiLearnedPlaceholder: "分析后会在此处显示本轮明确表达的偏好……",
    userInstructionsLabel: "用户主观偏好指令", // New
    userInstructionsPlaceholder: "例如：'我喜欢平静的蓝色灯光。' 或 '避免突然变化。'", // New
    // R5：原文案写着"最多200字"，但代码里从未截断（既没有 maxLength，后端也不截），
    // 而且现在语音转写会追加到这里。改成不设限，避免误导被试自我压缩叙述。
    userInstructionsHelp: "这能帮助系统理解你想要什么。可以打字，也可以用麦克风口述，想说多少都可以。", // New
    btnAnalyze: "生成环境氛围",
    btnAnalyzing: "正在分析...",
    btnReset: "重置所有状态", // New
    stressLevel: "环境强度",
    selectedStrategy: "当前策略",
    hideExpl: "隐藏逻辑解析",
    whyResult: "查看系统逻辑解析",
    adjustNegotiate: "调整与协商结果",
    ready: "准备就绪",
    readyDesc: "请连接一体化 UNO、先完成叙述前安静参考，再在左侧描述事件。",
    readyDescNarrative: "请在左侧描述压力事件；此模式只使用你的文字叙述。",
    // Toggles
    toggleSidebar: "切换侧边栏",
    toggleSimulator: "设备模拟器",
    // Components
    deviceLight: "智能灯光",
    deviceWind: "风力控制",
    deviceSound: "环境音效",
    off: "已关闭",
    playing: "播放中",
    range: "范围",
    cycle: "周期",
    color: "颜色",
    brightness: "亮度",
    effect: "特效",
    vol: "音量",
    expl1Narrative: "1. 叙述解读",
    negTitle: "参数控制",
    // R4：自由描述的"想要的环境"成为主控件。
    desiredEnvLabel: "描述你想要的放松环境",
    // R5：愿望框的开放式参考问题——只提示"可以谈哪些方面"，不给出任何具体
    // 的环境预设名称，避免把被试引向某一种预期。
    desiredEnvPrompt: "想到什么就说什么。你可以聊聊：希望周围是什么样的光线和颜色；想听到什么，又不想听到什么；是想要有空气流动拂过皮肤，还是完全的安静不动；节奏是慢一些，还是稍微再有点起伏；有没有什么是你希望避免的；以及在慢慢平静下来的过程中，你希望被怎样陪伴。没有想法的部分可以跳过。",
    desiredEnvPlaceholder: "用你自己的话，什么样的环境能让你放松下来？例如：'温暖昏暗的房间配柔和的雨声'，'平静的蓝色灯光和海浪'，'请不要有突然的变化'...",
    advancedLabel: "高级设置（手动滑块）",
    // R4：纯文字版落定摘要卡片。
    summaryTitle: "为你准备的落定摘要",
    summaryBodyHeading: "身体状态",
    summaryEnvHeading: "环境与原因",
    summaryTradeoffHeading: "取舍与替代",
    summaryAuditToggle: "技术审计信息（高级）",
    // 自动、只读的体验后恢复卡片（落定 vs 反思对比）。
    recoveryCardTitle: "体验后：你的身体在这几分钟里…",
    // --- 主动结束体验，以及随之出现的报告 -------------------------------------
    // 在这之前，退出一段正在进行的体验只有两条路：等倒计时归零，或按紧急停止。
    // "我结束了，给我看报告"只能被表达成"继续等"或"这是紧急情况"。
    btnEndExperience: "结束体验并查看报告",
    btnEndExperienceHint: "立即让灯光、风与声音归零，收尾这一段记录，并展开这一轮的完整报告。",
    experienceEndedByUser: "你结束了这段环境体验。",
    reportTitle: "这一轮的报告",
    reportLead: "下面的内容描述的是你刚刚坐过的这一轮：记录到了什么、你说了什么、这个环境是怎么定出来的、这些做法有什么依据。这里的任何内容都不会再改动任何设置——体验已经结束了。",

    // --- summary v2：四节结构 + 来源色标 + 两条互相独立的因果链 ---
    // 每一条可核对的陈述都带下面四个来源标签之一，让被试能一眼分清
    // "这是我自己的原话"和"这是知识库里写死的一个常数"。
    sumViewTitle: "这一轮发生了什么",
    sumViewSubtitle: "按顺序回答四个问题：记录到了什么、你说了什么、这个环境是怎么定出来的、这些做法有什么依据。",
    sumSourceLegend: "每一条的来源",
    sumSourceWords: "你说的",
    sumSourceComputed: "本地计算",
    sumSourcePreset: "预设常量",
    sumSourceNotUsed: "未使用",
    sumSourceWordsHint: "引自你写下或说出的内容，并已逐字核对回原文。",
    sumSourceComputedHint: "在这台机器上、用传感器记录的心跳间隔算出来的。没有上传到任何地方。",
    sumSourcePresetHint: "系统知识库里写死的一个固定数值，对每个人都一样。",
    sumSourceNotUsedHint: "这条通路存在，但本轮什么也没改变。",
    sumConfirmQuestion: "这些和你此刻的实际感受、实际需要相符吗？",
    sumConfirmYes: "是，符合",
    sumConfirmNo: "不符合，调整",

    // 第一节 —— 纯描述，不对任何数字下判断。
    sumSec1Title: "你的身体记录了什么",
    sumSec1Lead: "三段记录，以及从这三段里算出来的数字，仅此而已。",
    sumSec1NoPhysiology: "本轮没有记录心跳间隔，所以这一节是空的。",
    sumPhaseBaseline: "基线",
    sumPhaseReflection: "叙述时",
    sumPhaseSettling: "体验环境时",
    sumPhaseBaselineHint: "你刚坐下、刚戴上设备的那一段",
    sumPhaseSettlingMissing: "还没有这一段：它要等你真正把这套环境体验完之后才会产生，会出现在结束后的整体报告里。",
    sumPhaseSettlingUnavailable: "这一段太短，无法汇总，因此宁可留空也不做估计。",
    sumMetricHr: "心率",
    sumMetricRmssd: "RMSSD",
    sumMetricSdnn: "SDNN",
    sumMetricWindows: "个窗",
    sumMetricDuration: "时长",
    sumMetricIntervals: "个间期",
    sumMetricCorrected: "被校正的心跳",
    sumMetricSdnnShort: "不报告 —— 需要至少 120 秒",
    sumSec1ContrastHeading: "系统实际做的比较",
    sumSec1ContrastArousal: "叙述时 相对 基线",
    sumSec1ContrastRecovery: "体验环境时 相对 叙述时",
    sumSec1ContrastNone: "本轮没有这项对比。",
    // --- 体验段窗口的来历（只在体验后报告里出现）-------------------------------
    // 打印出来是为了让"缓冲区跨越了两段体验"这件事可见，而不是静默发生。
    // 对应 ExplanationView.tsx 里的 SettlingWindowNote。
    sumSec1WindowHeading: "这一段到底是哪一段",
    sumSec1WindowMissing: "本轮没有开始过体验段，因此没有起止时间可以显示。",
    // 砍掉后半句。「如果对不上怎么办」整段移入可折叠的边界区（第三条 Caveat），
    // 信息一字不丢，而时刻下面这一行回到一行。
    sumSec1WindowWhy: "以上是这段记录真实的起止时刻，可以对照你自己的印象核对。",
    sumSec1WindowOverlong: "这一段比单次体验可能的最长时间还要长。也就是说，这段记录很可能是从更早的一次体验就开始了、并一直延续到这一次，因此上面的数值把两次坐下混在了一起。请把它当作两次，而不是一次。",
    // --- 没有做对比时，说清楚为什么没有 ---------------------------------------
    sumRecoveryUnavailTitle: "这一段没有做对比",
    sumRecoveryUnavailCode: "记录下来的原因",
    sumRecoveryUnavailNotHrv: "这一轮使用的是「仅事件叙述」模式，全程没有采集任何心搏间期。所以没有可对比的东西，本来也不应该有——这不是失败。",
    sumRecoveryUnavailBaseline: "开头那段安静参考没有采到足够可用的心搏，因此没有一个可以拿来比照的参照。体验期间记录到的数据仍然完整保存了下来，只是无法据此做出对比。",
    sumRecoveryUnavailReflection: "叙述时记录的那一段没有采到足够可用的心搏，因此对比缺了「之前」的那一边。体验期间记录到的数据仍然完整保存了下来。",
    sumRecoveryUnavailSettling: "体验段太短：在它结束之前，采到的可用心搏太少。已经记录到的数据完整保存了下来，但这么短的一段，不编造出它并不具备的精度就无法概括，所以这里什么都不显示，而不是给你一个粗糙的结论。",
    sumRecoveryUnavailRequest: "这项对比是在本机上算出来的，而这一次没能连上那个计算。你的记录本身没有问题：原始间期已经保存，之后仍然可以从保存下来的文件里重新算出这项对比。",
    sumRecoveryUnavailDiscarded: "这一段体验记录在做出任何对比之前就被清空了——重新生成环境、切换输入方案、或在体验尚未结束时重置会话，都会导致这种情况。原始间期在被清空前已经归档，所以没有数据丢失，只是它从未变成一项对比。",
    sumRecoveryEndedUser: "这一次体验是你自己在倒计时结束前提前结束的，这也是一段记录偏短最常见的原因。",
    sumRecoveryEndedStopped: "本次按下了紧急停止，记录因此提前结束。",
    // 这一节必须始终带着的边界说明。它们改为折叠在 sumSec1CaveatsToggle 后面，
    // 而不是全部摊开压在数字上方：一个字都没删，但这一节不再一上来就先否定自己。
    // 第一条同时也是「基线不是静息状态」这件事唯一的落点——正文四个方向分支里
    // 逐条重复的那句提醒已经删掉，只留这里这一处。
    sumSec1CaveatsToggle: "这些数字的边界（点开看）",
    sumSec1Caveat1Title: "基线不是静息状态",
    sumSec1Caveat1Body: "基线是在你刚坐下、刚戴上设备之后的那几分钟采的。那一段本来就容易偏高，原因很平常——你刚活动过、刚被摆弄过设备、刚开始注意一个传感器。所以「叙述时比基线低」有很平常的解释，它不代表你放松了。",
    sumSec1Caveat2Title: "z 值不是统计显著性检验",
    sumSec1Caveat2Body: "上面每个 z 都是用少数几个互相重叠 50% 的 60 秒窗算出来的——每一段各自的窗数就印在上面。互相重叠的窗并不是彼此独立的观测。这只是一个原型内部为了决定一个设置而做的粗略比较，不是统计检验，也不能说明任何差别是真的。",
    // 从 sumSec1WindowWhy 后半句移过来，意思一字未改。
    sumSec1Caveat3Title: "如果这段时间对不上你的印象",
    sumSec1Caveat3Body: "如果上面的起止时刻看起来不像你刚刚坐过的那一段，那么这里的数值描述的就是别的东西，不应该当作你这次体验来读。",

    // 第二节 —— 你说了什么，系统从里面取走了什么。
    sumSec2Title: "你说了什么，系统听到了什么",
    sumSec2EmotionsHeading: "你说出口的情绪",
    sumSec2EmotionsNone: "系统没有找到能逐字引回给你的情绪词，因此宁可一条不记，也不去猜。",
    sumSec2QuoteLabel: "你的原话",
    sumSec2EmotionCap: "系统每轮最多保留五条带原话的情绪。你说出的至少有这么多，所以这个列表可能比你实际说的要短。",
    sumSec2ActivationHeading: "你当时被调动到什么程度",
    // 改写后的段落。旧措辞读起来像「你说了这么多都不算」，那并不是这个字段的含义。
    sumSec2ActivationBlank: "你说清楚了感受到什么——就是上面这些。但这一轮没有记录到你当时被调动到什么程度：你没有在叙述里直接说出来（比如「我很紧绷」「我心跳很快」），也没有拖动那个自评滑杆。所以这一项留白。",
    sumSec2ActivationStated: "这一项你确实直接说出来了，原话见下。",
    sumSec2ActivationSelfReport: "你拖动了自评滑杆，这个评分优先于任何从文字里推出来的唤起水平。",
    sumSec2FusionHeading: "两类证据是怎么比较的",
    // resolution_reason === 'activation_unstated' 时 mixed_or_ambiguous 的真实含义：
    // 是「无从比较」，不是「两者互相矛盾」。
    sumSec2FusionUnstated: "系统给这一轮标的是 mixed_or_ambiguous。这个标签在这里的意思是「无从比较」——你从未陈述过自己的唤起水平，也就没有第二句话可以拿来和记录相对照。它不表示你的话和你的身体互相矛盾。",
    // 两个分支都改成结论前置、对冲后置：这句话的重点是那个发现，
    // 保留条件是它后面的一个从句，而不是它的框架。
    sumSec2FusionConflict: "你陈述的唤起水平和记录移动的方向指向相反——你说的和身体记录的不是同一件事。两者都保留，谁也不覆盖谁，系统不从这一对里得出结论。",
    sumSec2FusionConverging: "你陈述的唤起水平和记录移动的方向一致——你说的和身体记录的是同一件事。（两个都是粗测，一致不等于一定对。）",
    sumSec2FusionNoPhysiology: "本轮只用了你的话，没有第二条证据线可供比较。",
    sumSec2FusionInsufficient: "本轮的记录质量不足以拿来比较，因此只使用了你的话。",
    sumSec2FusionIndeterminate: "本轮的记录没有给出清晰方向，因此没有东西可以和你的陈述相比较。",
    // v6 状态 `stated_activation_without_bodily_change`。这段文案的约束：
    // 两项观察都要说出来，不判定谁对谁错，不称之为冲突、错误或异常，并且要把
    // 「窗口本来就可能长这样」的常见原因写明——以此堵住「记录证明你搞错了自己」
    // 这一种读法。
    sumSec2FusionStatedWithoutBodily: "你自己报告的被调动程度，比记录到的身体变化更强。你报告的是中等偏上的程度；记录则始终停留在它自己的基线区间里，没有朝任何一侧移动到足以算作变化的幅度。两边都按原样保留。这是很常见的一种形态，不是异常：窗口偏短或偏嘈杂会呈现成这样，一种这类记录本来就测不到的真实变化也会呈现成这样。系统不把其中任何一边当作正确的那一边。",
    // v6：自评「低」+ 记录没有移动。状态与「低 + 移向平缓」相同，
    // 但证据是一种「缺席」，措辞必须把这一点说出来。
    sumSec2FusionLowNoChange: "你报告的唤起水平较低，记录也没有离开它自己的基线区间。两者方向上并不相反。但「没有发生移动」并不等于「平静的证据」——它只说明没有找到大到足以被记录下来的变化。",

    // 第三节 —— 两条互相独立的链。
    sumSec3Title: "这个环境是怎么定出来的",
    sumSec3Lead: "两条互不相干的通路。它们之间没有任何数据往来，而且只有一条能影响到不止一个设置。",
    sumSec3ChainATitle: "链 A · 你的原话 → 氛围预设 → 固定公式 → 颜色、亮度、风力、音量",
    sumSec3ChainBTitle: "链 B · 你被记录下来的心跳间隔 → 呼吸节律",
    sumSec3ChainBOnly: "呼吸节律是这条通路唯一能到达的设置。",
    sumSec3ChainActive: "本轮起了作用",
    sumSec3ChainInactive: "本轮什么也没改变",
    sumSec3PresetPicked: "你的原话选中了这个预设",
    sumSec3PresetDefault: "你的话里没有能选中预设的片段，因此用了中性的默认预设",
    // 这次重构就是为了这两句话。
    sumSec3PhysNoEffect: "这一轮，你的身体数据没有改变任何一个环境参数。",
    sumSec3PhysDidEffect: "这一轮，你的身体数据只决定了一件事：呼吸节律。",
    sumSec3PhysNeverReads: "颜色、亮度、风力、音量、播放速度从不读取你的身体数据——这一轮不读，任何一轮都不读。代码里根本没有从记录通往它们的路径。",
    sumSec3ReasonHeading: "原因",
    sumSec3OutputsHeading: "每一个设置，以及是什么决定了它",
    sumOutLightColor: "灯光颜色",
    sumOutLightBrightness: "亮度",
    sumOutWindRange: "风力",
    sumOutSoundTrack: "声景曲目",
    sumOutSoundVolume: "音量",
    sumOutPlaybackSpeed: "播放速度",
    sumOutBreathPacer: "呼吸节律",
    sumDriverNarrative: "你的原话",
    sumDriverPhysiology: "你被记录的心跳间隔",
    sumDriverPreset: "预设常量",
    sumDriverUserBound: "你自己的设置",
    sumDriverDefault: "默认值，没有任何东西选中它",
    // A0. 两句话，不是一句。原来无论如何都写「你设定的范围」，但这些上下限
    // 从来不是参与者设的：它们直接来自程序内置的默认值，能改它们的滑块也已
    // 隐藏。视图按 link.bounds_source 选择措辞，只说真实发生过的事。
    sumBoundsLabel: "并被限制在系统默认的安全范围内",
    sumBoundsLabelUser: "并被限制在你设定的范围内",
    sumBoundsHintDefault: "这个上下限不是你选的，是这个原型内置的安全范围。",
    sumBoundsHintUser: "这个上下限和内置默认值不同，说明本次会话中它被调整过。",
    sumBoundsLabelUnknown: "并被限制在这个范围内",
    sumBoundsHintUnknown: "这份存档早于来源记录功能，无法判断这个上下限当时是否被调整过。",

    // A4 —— 「你的话 → 影响了什么」对照表。
    sumSec3InputMapHeading: "你的话，影响了什么",
    sumSec3InputMapLead: "每个参数一行。凡是你自己的说法起了作用的，这里逐字引用那一小段；没起作用的，就写清楚是什么决定了它。",
    sumSec3InputMapColParam: "参数",
    sumSec3InputMapColSource: "由什么决定",
    sumSec3InputMapColQuote: "来自你的原话",
    sumSec3InputMapFromPreset: "来自预设，不来自你的话。",
    sumSec3InputMapFromPhysiology: "来自你被记录的心跳间隔，不来自你的话。",
    sumSec3InputMapFromSetting: "来自设置项或你明确提出的回避，不来自愿望描述。",
    sumSec3InputMapFromDefault: "你说的话没有影响到这一项，它是默认值。",

    // 第四节 —— 这些做法的依据。
    sumSec4Title: "这些做法的依据",
    sumSec4Toggle: "展开依据与文献出处",
    sumSec4RationaleEffect: "为什么取这些值",
    sumSec4RationaleScene: "对应哪种环境原型",
    sumSec4Citations: "本轮引用的文献",
    sumSec4Supports: "支持的是",
    sumSec4Caveat: "这些文献支持的是一种谨慎的设计取向，并不能证明这一套具体的光、声、风组合对你会起什么作用。",
    sumSec4None: "本轮没有记录到文献出处。",

    // 技术审计区新增项。
    sumAuditPresetResolution: "预设判定过程",
    sumAuditFusionReason: "证据关系判定原因",
    sumAuditPhysInfluence: "生理影响",
    sumAuditCausalChain: "因果链",

    btnRegen: "重新生成",
    btnRegenerating: "正在重新生成...",
    btnConfirm: "确认并保存结果",
    voiceListening: "正在聆听...",
    voiceProcessing: "正在忠实转写...",
    voiceError: "麦克风错误",
    // Voice Overlay
    voiceRecording: "正在录音...",
    voiceTapToStop: "点击完成",
    voiceGuideContext: "请深呼吸。为了让AI更准确地解读，建议您尝试讲述 3 分钟左右。\n\n建议陈述结构：\n1. 客观事件：发生了什么事？(Trigger)\n2. 身体感受：身体有什么直接反应？(心跳加速、呼吸急促、肌肉紧绷？)\n3. 情绪命名：你现在的具体情绪是什么？(焦虑、愤怒、无助？)",
    voiceGuideContextOnly: "请用自己的话描述这次压力事件。\n\n建议陈述结构：\n1. 发生了什么？\n2. 当时出现了哪些想法和情绪？\n3. 现在希望获得怎样的支持或环境氛围？",
    voiceGuideFeedback: "请具体描述您希望调整的地方（例如：“灯光太亮了”，“我想要更平静的音乐”）。",
    // Memory Bank
    memTitle: "明确偏好记录",
    memDesc: "这里只保存用户明确表达的偏好，不推断隐藏特质。",
    memNew: "新明确记录",
    memEmpty: "暂未记录明确偏好。"
  }
};

export const getTexts = (lang: Language) => t[lang];
