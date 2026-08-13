#include <Arduino.h>
#include <FastLED.h>
#include <avr/interrupt.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

// Integrated AuraFlow controller for Arduino Uno R3:
//   - receives light/fan commands from AuraFlow;
//   - samples PulseSensor at 500 Hz;
//   - sends IBI/HR/RMSSD back to AuraFlow on the same full-duplex USB serial.
// Communication is newline-framed USB serial at 115200 baud.
//
// Confirmed physical wiring:
//   D6  -> WS2812B data input
//   D9  -> fan/motor driver PWM input A
//   D10 -> fan/motor driver input B (held LOW for one direction)
//   A0  -> PulseSensor purple signal wire
//   5V  -> PulseSensor red power wire
//   GND -> PulseSensor black ground wire
//
// Timer2 is reserved for PulseSensor sampling, so do not use PWM on D3/D11.

const uint8_t FAN_PIN_A = 10;
const uint8_t FAN_PIN_B = 9;
const uint8_t LED_PIN = 6;
const uint8_t LED_COUNT = 40;
const uint8_t PULSE_INPUT_PIN = A0;
const int PULSE_THRESHOLD = 550;

#define LED_TYPE WS2812B
#define COLOR_ORDER GRB

const unsigned long SERIAL_BAUD = 115200;
const uint8_t SERIAL_BUFFER_SIZE = 160;
const float DEFAULT_CYCLE_SECONDS = 4.0f;
const float DEFAULT_PAUSE_RATIO = 0.25f;
const unsigned long LED_REFRESH_INTERVAL_MS = 40;

const uint16_t MIN_VALID_IBI_MS = 450;
const uint16_t MAX_VALID_IBI_MS = 1300;
const uint8_t RMSSD_WINDOW_SIZE = 60;
const uint8_t RMSSD_MIN_INTERVALS = 17;

CRGB leds[LED_COUNT];

enum LightEffect : uint8_t {
  EFFECT_SOLID,
  EFFECT_BREATHE,
  EFFECT_FLASH,
};

struct FanConfig {
  uint8_t motorMax;
  uint8_t motorMin;
  float cycleSeconds;
  // R3: length of the inhale (rise) portion of the breath. The exhale is the
  // remainder of cycleSeconds. Defaults to cycleSeconds*0.5 for a symmetric wave,
  // which reproduces the pre-R3 behaviour when no "br" key is received.
  float inhaleSeconds;
};

struct LightConfig {
  uint32_t color;
  uint8_t brightness;
  LightEffect effect;
  float cycleSeconds;
  // R3: inhale (rise) length; see FanConfig::inhaleSeconds.
  float inhaleSeconds;
};

FanConfig fanConfig = {0, 0, DEFAULT_CYCLE_SECONDS, DEFAULT_CYCLE_SECONDS * 0.5f};
LightConfig lightConfig = {0x000000UL, 0, EFFECT_SOLID, DEFAULT_CYCLE_SECONDS, DEFAULT_CYCLE_SECONDS * 0.5f};

uint8_t lastFanSpeed = 255;  // Forces the first PWM write.
uint32_t lastLedColor = 0xFFFFFFFFUL;
uint8_t lastLedBrightness = 255;
unsigned long lastLedRefreshMs = 0;

char serialBuffer[SERIAL_BUFFER_SIZE];
uint8_t serialLength = 0;
bool serialOverflow = false;

// Pulse values shared between the Timer2 ISR and loop().
volatile int rawPulseSignal = 512;
volatile uint16_t latestDetectedIbiMs = 600;
volatile bool beatAvailable = false;

// Pulse detector state, used only inside the ISR.
volatile unsigned long sampleCounterMs = 0;
volatile unsigned long lastBeatTimeMs = 0;
volatile int peakValue = 512;
volatile int troughValue = 512;
volatile int adaptiveThreshold = PULSE_THRESHOLD;
volatile int pulseAmplitude = 100;
volatile bool insidePulse = false;
volatile bool firstBeat = true;
volatile bool secondBeat = false;

// Rolling NN interval buffer, used only in loop().
uint16_t nnIntervals[RMSSD_WINDOW_SIZE];
uint8_t nnWriteIndex = 0;
uint8_t nnCount = 0;

ISR(TIMER2_COMPA_vect) {
  rawPulseSignal = analogRead(PULSE_INPUT_PIN);
  sampleCounterMs += 2;

  const unsigned long timeSinceLastBeat = sampleCounterMs - lastBeatTimeMs;

  if (rawPulseSignal < adaptiveThreshold &&
      timeSinceLastBeat > (latestDetectedIbiMs / 5UL) * 3UL &&
      rawPulseSignal < troughValue) {
    troughValue = rawPulseSignal;
  }

  if (rawPulseSignal > adaptiveThreshold && rawPulseSignal > peakValue) {
    peakValue = rawPulseSignal;
  }

  if (timeSinceLastBeat > 250 &&
      rawPulseSignal > adaptiveThreshold &&
      !insidePulse &&
      timeSinceLastBeat > (latestDetectedIbiMs / 5UL) * 3UL) {
    insidePulse = true;
    latestDetectedIbiMs =
      (uint16_t)(sampleCounterMs - lastBeatTimeMs);
    lastBeatTimeMs = sampleCounterMs;

    if (firstBeat) {
      firstBeat = false;
      secondBeat = true;
      return;
    }

    if (secondBeat) secondBeat = false;
    beatAvailable = true;
  }

  if (rawPulseSignal < adaptiveThreshold && insidePulse) {
    insidePulse = false;
    pulseAmplitude = peakValue - troughValue;
    adaptiveThreshold = troughValue + pulseAmplitude / 2;
    peakValue = adaptiveThreshold;
    troughValue = adaptiveThreshold;
  }

  if (timeSinceLastBeat > 2500) {
    adaptiveThreshold = PULSE_THRESHOLD;
    peakValue = 512;
    troughValue = 512;
    lastBeatTimeMs = sampleCounterMs;
    latestDetectedIbiMs = 600;
    insidePulse = false;
    firstBeat = true;
    secondBeat = false;
    beatAvailable = false;
  }
}

void startPulseSamplingTimer() {
  noInterrupts();
  TCCR2A = _BV(WGM21);
  TCCR2B = 0;
  TCNT2 = 0;
  OCR2A = 249;
  TIMSK2 = _BV(OCIE2A);
  TCCR2B = _BV(CS22) | _BV(CS20);  // /128: 500 Hz at 16 MHz.
  interrupts();
}

bool takeDetectedBeat(uint16_t& ibiMs) {
  noInterrupts();
  const bool available = beatAvailable;
  if (available) {
    ibiMs = latestDetectedIbiMs;
    beatAvailable = false;
  }
  interrupts();
  return available;
}

void addNnInterval(uint16_t ibiMs) {
  nnIntervals[nnWriteIndex] = ibiMs;
  nnWriteIndex = (nnWriteIndex + 1) % RMSSD_WINDOW_SIZE;
  if (nnCount < RMSSD_WINDOW_SIZE) nnCount++;
}

bool calculateRmssd(float& rmssdMs) {
  if (nnCount < RMSSD_MIN_INTERVALS) return false;

  const uint8_t oldestIndex = nnCount < RMSSD_WINDOW_SIZE ? 0 : nnWriteIndex;
  uint16_t previous = nnIntervals[oldestIndex];
  uint32_t sumSquaredDifferences = 0;

  for (uint8_t offset = 1; offset < nnCount; offset++) {
    const uint8_t index = (oldestIndex + offset) % RMSSD_WINDOW_SIZE;
    const int32_t difference = (int32_t)nnIntervals[index] - previous;
    sumSquaredDifferences += (uint32_t)(difference * difference);
    previous = nnIntervals[index];
  }

  rmssdMs = sqrt((float)sumSquaredDifferences / (nnCount - 1));
  return true;
}

void updatePhysiology() {
  uint16_t ibiMs = 0;
  if (!takeDetectedBeat(ibiMs) ||
      ibiMs < MIN_VALID_IBI_MS ||
      ibiMs > MAX_VALID_IBI_MS) {
    return;
  }

  addNnInterval(ibiMs);
  const float heartRateBpm = 60000.0f / ibiMs;
  float rmssdMs = 0.0f;
  const bool rmssdReady = calculateRmssd(rmssdMs);

  // Q remains compatible with the optional MindEase backend.
  Serial.print('Q');
  Serial.println(ibiMs);

  // AuraFlow reads M,time_ms,ibi_ms,hr_bpm,rmssd_ms,nn_count.
  Serial.print(F("M,"));
  Serial.print(millis());
  Serial.print(',');
  Serial.print(ibiMs);
  Serial.print(',');
  Serial.print(heartRateBpm, 2);
  Serial.print(',');
  if (rmssdReady) {
    Serial.print(rmssdMs, 2);
  } else {
    Serial.print(F("NA"));
  }
  Serial.print(',');
  Serial.println(nnCount);
}

uint8_t clampByte(long value) {
  if (value < 0) return 0;
  if (value > 255) return 255;
  return (uint8_t)value;
}

float validCycleOr(float value, float fallback) {
  // AuraFlow emits 2-12 seconds. Keep a wider, safe range for manual tests.
  if (!isfinite(value) || value < 0.1f || value > 60.0f) return fallback;
  return value;
}

// R3: asymmetric breathing waveform. Within [0, inhaleMs) the factor rises
// 0 -> 1 (half-cosine); within [inhaleMs, cycleMs) it falls 1 -> 0. When
// inhaleSeconds <= 0 (or is degenerate) it defaults to cycleSeconds*0.5, giving a
// symmetric rise/fall. The output stays in [0,1] and is continuous at the inhale
// boundary and at the cycle wrap.
float calculateBreathFactor(unsigned long nowMs, float cycleSeconds, float inhaleSeconds) {
  const float safeCycle = validCycleOr(cycleSeconds, DEFAULT_CYCLE_SECONDS);
  const unsigned long cycleMs = (unsigned long)(safeCycle * 1000.0f);
  if (cycleMs == 0) return 0.0f;

  float inhale = inhaleSeconds;
  if (!(inhale > 0.0f) || inhale >= safeCycle) inhale = safeCycle * 0.5f;
  const unsigned long inhaleMs = (unsigned long)(inhale * 1000.0f);
  const unsigned long t = nowMs % cycleMs;

  if (inhaleMs == 0 || inhaleMs >= cycleMs) {
    // Degenerate split: symmetric half-cosine over the whole cycle.
    const float phase = (float)t / (float)cycleMs;
    return (1.0f - cos(phase * 2.0f * PI)) * 0.5f;
  }

  if (t < inhaleMs) {
    // Inhale: rise 0 -> 1.
    const float p = (float)t / (float)inhaleMs;
    return (1.0f - cos(p * PI)) * 0.5f;
  }
  // Exhale: fall 1 -> 0 over the remainder of the cycle.
  const float p = (float)(t - inhaleMs) / (float)(cycleMs - inhaleMs);
  return (1.0f + cos(p * PI)) * 0.5f;
}

bool parseHexColor(const char* text, uint32_t& output) {
  if (text == NULL) return false;
  if (*text == '#') ++text;
  if (strlen(text) != 6) return false;

  char* end = NULL;
  const unsigned long value = strtoul(text, &end, 16);
  if (end == text || *end != '\0' || value > 0xFFFFFFUL) return false;

  output = (uint32_t)value;
  return true;
}

void skipWhitespace(const char*& cursor) {
  while (*cursor == ' ' || *cursor == '\t' || *cursor == '\r' || *cursor == '\n') {
    ++cursor;
  }
}

bool consumeCharacter(const char*& cursor, char expected) {
  skipWhitespace(cursor);
  if (*cursor != expected) return false;
  ++cursor;
  return true;
}

bool parseQuotedText(const char*& cursor, char* output, uint8_t capacity) {
  skipWhitespace(cursor);
  if (*cursor != '"' || capacity < 2) return false;
  ++cursor;

  uint8_t length = 0;
  while (*cursor != '\0' && *cursor != '"') {
    if (*cursor == '\\') return false;  // AuraFlow fields do not need escapes.
    if (length + 1 >= capacity) return false;
    output[length++] = *cursor++;
  }

  if (*cursor != '"') return false;
  ++cursor;
  output[length] = '\0';
  return true;
}

bool parseLongValue(const char*& cursor, long& output) {
  skipWhitespace(cursor);
  char* end = NULL;
  output = strtol(cursor, &end, 10);
  if (end == cursor) return false;
  cursor = end;
  return true;
}

bool parseFloatValue(const char*& cursor, float& output) {
  skipWhitespace(cursor);
  char* end = NULL;
  output = (float)strtod(cursor, &end);
  if (end == cursor || !isfinite(output)) return false;
  cursor = end;
  return true;
}

const char* findArrayForKey(const char* json, const char* key) {
  const char* keyPosition = strstr(json, key);
  if (keyPosition == NULL) return NULL;
  return strchr(keyPosition + strlen(key), '[');
}

LightEffect parseEffectName(const char* effect, LightEffect fallback) {
  if (strcmp(effect, "solid") == 0) return EFFECT_SOLID;
  if (strcmp(effect, "breathe") == 0) return EFFECT_BREATHE;
  if (strcmp(effect, "flash") == 0) return EFFECT_FLASH;
  return fallback;
}

bool parseLightArray(const char* json, LightConfig& output, bool& present) {
  const char* cursor = findArrayForKey(json, "\"l\"");
  present = cursor != NULL;
  if (!present) return true;

  ++cursor;  // Skip '['.
  char colorText[8];
  if (!parseQuotedText(cursor, colorText, sizeof(colorText))) return false;
  if (!consumeCharacter(cursor, ',')) return false;

  long brightness = 0;
  if (!parseLongValue(cursor, brightness)) return false;
  if (!consumeCharacter(cursor, ',')) return false;

  output = lightConfig;
  if (!parseHexColor(colorText, output.color)) return false;
  output.brightness = clampByte(brightness);

  skipWhitespace(cursor);
  if (*cursor == '"') {
    // Current format: [color, brightness, effect, cycle].
    char effectText[9];
    if (!parseQuotedText(cursor, effectText, sizeof(effectText))) return false;
    output.effect = parseEffectName(effectText, output.effect);
    if (!consumeCharacter(cursor, ',')) return false;
    float cycle = output.cycleSeconds;
    if (!parseFloatValue(cursor, cycle)) return false;
    output.cycleSeconds = validCycleOr(cycle, output.cycleSeconds);
  } else {
    // Legacy format: [color, brightness, cycle]. It contained no effect, so
    // a non-zero light is interpreted as the system's usual breathing mode.
    float cycle = output.cycleSeconds;
    if (!parseFloatValue(cursor, cycle)) return false;
    output.cycleSeconds = validCycleOr(cycle, output.cycleSeconds);
    output.effect = output.brightness == 0 ? EFFECT_SOLID : EFFECT_BREATHE;
  }

  // Default to a symmetric split for this command; an optional "br" key later in
  // the same line overrides it. This keeps commands without "br" fully symmetric.
  output.inhaleSeconds = output.cycleSeconds * 0.5f;
  return consumeCharacter(cursor, ']');
}

bool parseFanArray(const char* json, FanConfig& output, bool& present) {
  const char* cursor = findArrayForKey(json, "\"f\"");
  present = cursor != NULL;
  if (!present) return true;

  ++cursor;  // Skip '['.
  long motorMax = 0;
  long motorMin = 0;
  float cycle = fanConfig.cycleSeconds;

  if (!parseLongValue(cursor, motorMax)) return false;
  if (!consumeCharacter(cursor, ',')) return false;
  if (!parseLongValue(cursor, motorMin)) return false;
  if (!consumeCharacter(cursor, ',')) return false;
  if (!parseFloatValue(cursor, cycle)) return false;
  if (!consumeCharacter(cursor, ']')) return false;

  output.motorMax = clampByte(motorMax);
  output.motorMin = clampByte(motorMin);
  if (output.motorMin > output.motorMax) {
    const uint8_t temporary = output.motorMin;
    output.motorMin = output.motorMax;
    output.motorMax = temporary;
  }
  output.cycleSeconds = validCycleOr(cycle, fanConfig.cycleSeconds);
  // Symmetric by default; overridden by an optional "br" key on the same line.
  output.inhaleSeconds = output.cycleSeconds * 0.5f;
  return true;
}

// R3: optional top-level "br":[inhaleSec, exhaleSec]. Only br[0] (inhale) is
// consumed; the exhale is implied by the cycle already carried in "l"/"f". Old
// firmware never looked for this key, so emitting it is fully back-compatible.
bool parseBreathArray(const char* json, float& inhaleOut, bool& present) {
  const char* cursor = findArrayForKey(json, "\"br\"");
  present = cursor != NULL;
  if (!present) return true;

  ++cursor;  // Skip '['.
  float inhale = 0.0f;
  if (!parseFloatValue(cursor, inhale)) return false;

  // The optional second element (exhale) is accepted and ignored.
  skipWhitespace(cursor);
  if (*cursor == ',') {
    ++cursor;
    float exhale = 0.0f;
    if (!parseFloatValue(cursor, exhale)) return false;
  }
  if (!consumeCharacter(cursor, ']')) return false;

  inhaleOut = inhale;
  return true;
}

bool isAllOffCommand(const char* json) {
  const char* cursor = strstr(json, "\"p\"");
  if (cursor == NULL) return false;
  cursor = strchr(cursor + 3, ':');
  if (cursor == NULL) return false;
  ++cursor;
  skipWhitespace(cursor);
  return strncmp(cursor, "false", 5) == 0;
}

void allOutputsOff() {
  fanConfig.motorMax = 0;
  fanConfig.motorMin = 0;
  fanConfig.cycleSeconds = DEFAULT_CYCLE_SECONDS;
  fanConfig.inhaleSeconds = DEFAULT_CYCLE_SECONDS * 0.5f;

  lightConfig.color = 0x000000UL;
  lightConfig.brightness = 0;
  lightConfig.effect = EFFECT_SOLID;
  lightConfig.cycleSeconds = DEFAULT_CYCLE_SECONDS;
  lightConfig.inhaleSeconds = DEFAULT_CYCLE_SECONDS * 0.5f;
}

bool processCommand(const char* json) {
  if (isAllOffCommand(json)) {
    allOutputsOff();
    Serial.println(F("OK off"));
    return true;
  }

  LightConfig nextLight = lightConfig;
  FanConfig nextFan = fanConfig;
  bool lightPresent = false;
  bool fanPresent = false;

  if (!parseLightArray(json, nextLight, lightPresent) ||
      !parseFanArray(json, nextFan, fanPresent) ||
      (!lightPresent && !fanPresent)) {
    Serial.println(F("ERR command"));
    return false;
  }

  // R3: the optional top-level "br":[inhale, exhale] overrides the symmetric
  // split that parseLightArray/parseFanArray defaulted to. When "br" is absent,
  // inhaleSeconds stays cycle*0.5 and the waveform remains symmetric (full
  // back-compat with commands from older AuraFlow builds).
  float inhaleSeconds = 0.0f;
  bool breathPresent = false;
  if (!parseBreathArray(json, inhaleSeconds, breathPresent)) {
    Serial.println(F("ERR command"));
    return false;
  }
  if (breathPresent) {
    // Clamp against each cycle so the implied exhale (cycle - inhale) stays
    // valid; a degenerate value falls back to a symmetric half-cycle split.
    nextLight.inhaleSeconds = validCycleOr(inhaleSeconds, nextLight.cycleSeconds * 0.5f);
    nextFan.inhaleSeconds = validCycleOr(inhaleSeconds, nextFan.cycleSeconds * 0.5f);
  }

  // Apply only after the complete command has passed validation.
  if (lightPresent) lightConfig = nextLight;
  if (fanPresent) fanConfig = nextFan;
  Serial.println(F("OK"));
  return true;
}

void readSerialCommands() {
  while (Serial.available() > 0) {
    const char incoming = (char)Serial.read();
    if (incoming == '\r') continue;

    if (incoming == '\n') {
      if (serialOverflow) {
        Serial.println(F("ERR too long"));
      } else if (serialLength > 0) {
        serialBuffer[serialLength] = '\0';
        processCommand(serialBuffer);
      }
      serialLength = 0;
      serialOverflow = false;
      continue;
    }

    if (!serialOverflow) {
      if (serialLength + 1 < SERIAL_BUFFER_SIZE) {
        serialBuffer[serialLength++] = incoming;
      } else {
        serialOverflow = true;
      }
    }
  }
}

void renderLight(uint32_t color, uint8_t brightness) {
  if (color == lastLedColor && brightness == lastLedBrightness) return;

  FastLED.setBrightness(brightness);
  fill_solid(leds, LED_COUNT, CRGB(color));
  FastLED.show();
  lastLedColor = color;
  lastLedBrightness = brightness;
}

void updateLight(unsigned long nowMs) {
  // WS2812B transmission briefly masks interrupts on AVR. Limiting updates to
  // 25 Hz keeps the breathing animation smooth while reducing PPG sample jitter.
  if (nowMs - lastLedRefreshMs < LED_REFRESH_INTERVAL_MS) return;
  lastLedRefreshMs = nowMs;

  uint8_t desiredBrightness = lightConfig.brightness;

  if (lightConfig.effect == EFFECT_FLASH) {
    const unsigned long cycleMs =
      (unsigned long)(validCycleOr(lightConfig.cycleSeconds, DEFAULT_CYCLE_SECONDS) * 1000.0f);
    const bool isOn = cycleMs > 0 && (nowMs % cycleMs) < (cycleMs / 2);
    desiredBrightness = isOn ? lightConfig.brightness : 0;
  }
  if (lightConfig.effect == EFFECT_BREATHE && lightConfig.brightness > 0) {
    const float factor = calculateBreathFactor(nowMs, lightConfig.cycleSeconds, lightConfig.inhaleSeconds);
    const uint8_t minimum = lightConfig.brightness < 2 ? lightConfig.brightness : 2;
    desiredBrightness = (uint8_t)lround(
      minimum + (lightConfig.brightness - minimum) * factor
    );
  }
  renderLight(lightConfig.color, desiredBrightness);
}

void updateFan(unsigned long nowMs) {
  uint8_t speed = 0;
  if (fanConfig.motorMax > 0 || fanConfig.motorMin > 0) {
    const float factor = calculateBreathFactor(nowMs, fanConfig.cycleSeconds, fanConfig.inhaleSeconds);
    speed = (uint8_t)lround(
      fanConfig.motorMin + (fanConfig.motorMax - fanConfig.motorMin) * factor
    );
  }

  if (speed != lastFanSpeed) {
    analogWrite(FAN_PIN_A, speed);
    digitalWrite(FAN_PIN_B, LOW);
    lastFanSpeed = speed;
  }
}

void setup() {
  Serial.begin(SERIAL_BAUD);

  pinMode(FAN_PIN_A, OUTPUT);
  pinMode(FAN_PIN_B, OUTPUT);
  analogWrite(FAN_PIN_A, 0);
  digitalWrite(FAN_PIN_B, LOW);

  FastLED.addLeds<LED_TYPE, LED_PIN, COLOR_ORDER>(leds, LED_COUNT);
  FastLED.clear(true);
  allOutputsOff();

  Serial.println(F("AuraFlow Uno R3 ready"));
  Serial.println(F("# Integrated HR/RMSSD + light + fan, 115200 baud"));
  startPulseSamplingTimer();
}

void loop() {
  readSerialCommands();
  updatePhysiology();

  const unsigned long nowMs = millis();
  updateFan(nowMs);
  updateLight(nowMs);
}
