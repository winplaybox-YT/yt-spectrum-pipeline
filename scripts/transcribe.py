"""Word-timed transcript with faster-whisper (CPU int8). Writes JSON:
{"language": "hi", "duration": 123.4, "segments": [{"start","end","text","words":[{"start","end","word"}]}]}

  python scripts/transcribe.py in.mp3 out.json [--model small] [--language hi]
"""
import argparse, json
from faster_whisper import WhisperModel

p = argparse.ArgumentParser()
p.add_argument("audio"); p.add_argument("out")
p.add_argument("--model", default="small")
p.add_argument("--language", default=None)
a = p.parse_args()

model = WhisperModel(a.model, device="cpu", compute_type="int8")
# Songs/bhajans: Silero VAD merges sung verses into 30 s blocks or drops them, so no VAD; no_speech_prob is high
# under music even for real vocals, so filter on confidence and repetition (hallucination loops) instead.
segments, info = model.transcribe(
    a.audio, language=a.language or None, word_timestamps=True, vad_filter=False,
    beam_size=5, condition_on_previous_text=False,
)
segments = [s for s in segments if s.avg_logprob > -1.0 and s.compression_ratio < 2.8 and s.text.strip()]
out = {"language": info.language, "duration": info.duration, "segments": []}
for s in segments:
    out["segments"].append({
        "start": round(s.start, 2), "end": round(s.end, 2), "text": s.text.strip(),
        "words": [{"start": round(w.start, 2), "end": round(w.end, 2), "word": w.word.strip()} for w in (s.words or []) if w.word.strip()],
    })
json.dump(out, open(a.out, "w", encoding="utf-8"), ensure_ascii=False)
print(f"[transcribe] {info.language} {info.duration:.1f}s {len(out['segments'])} segments")
