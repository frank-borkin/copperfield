#!/usr/bin/env python3
"""Live microphone transcription with faster_whisper.

Listens to the default microphone, transcribes each utterance when you pause,
and appends "[YYYY-MM-DD HH:MM:SS] text" lines to the given file. Ctrl+C stops.

Usage: python transcribe.py OUTPUT_FILE [--model small] [--threshold 0.01]
Requires: pip install faster-whisper sounddevice numpy
"""
import argparse
import queue
from datetime import datetime, timedelta

import numpy as np
import sounddevice as sd
from faster_whisper import WhisperModel

SAMPLE_RATE = 16000
BLOCK_SEC = 0.1
PAUSE_SEC = 0.8      # silence that ends an utterance
MAX_UTTERANCE_SEC = 5


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("filename", help="file to append timestamped transcript lines to")
    p.add_argument("--model", default="small", help="whisper model size (default: small)")
    p.add_argument("--threshold", type=float, default=0.01,
                   help="RMS level treated as speech (default: 0.01)")
    p.add_argument("--language", default=None, help="spoken language code, e.g. de. If set and not en, "
                   "output is translated to English (default: auto, no translation)")
    args = p.parse_args()

    model = WhisperModel(args.model, device="auto", compute_type="auto")
    blocks: queue.Queue = queue.Queue()

    def on_audio(indata, frames, time_info, status):
        blocks.put(indata[:, 0].copy())

    def transcribe(chunks, started, out):
        audio = np.concatenate(chunks)
        task = "translate" if args.language and args.language != "en" else "transcribe"
        segments, _ = model.transcribe(audio, language=args.language, task=task, vad_filter=True)
        text = " ".join(s.text.strip() for s in segments).strip()
        if text:
            line = f"[{started:%Y-%m-%d %H:%M:%S}] {text}"
            print(line, flush=True)
            out.write(line + "\n")
            out.flush()

    buf, started, silent = [], None, 0.0
    print("Listening... Ctrl+C to stop.")
    with open(args.filename, "a", encoding="utf-8") as out, sd.InputStream(
        samplerate=SAMPLE_RATE, channels=1, dtype="float32",
        blocksize=int(SAMPLE_RATE * BLOCK_SEC), callback=on_audio,
    ):
        try:
            while True:
                block = blocks.get()
                loud = float(np.sqrt(np.mean(block ** 2))) > args.threshold
                if loud and not buf:
                    started = datetime.now() - timedelta(seconds=BLOCK_SEC)
                if loud or buf:
                    buf.append(block)
                    silent = 0.0 if loud else silent + BLOCK_SEC
                    if silent >= PAUSE_SEC or len(buf) * BLOCK_SEC >= MAX_UTTERANCE_SEC:
                        transcribe(buf, started, out)
                        buf, silent = [], 0.0
        except KeyboardInterrupt:
            if buf:
                transcribe(buf, started, out)
            print("\nStopped.")


if __name__ == "__main__":
    main()
