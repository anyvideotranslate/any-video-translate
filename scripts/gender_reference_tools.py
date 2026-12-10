"""Shared lossless sample export for provider-free gender reference checks."""
import wave
import numpy as np

def write_audio(path, samples, sr):
    with wave.open(str(path),"wb") as output:
        output.setnchannels(1)
        output.setsampwidth(2)
        output.setframerate(sr)
        output.writeframes(np.clip(np.rint(samples*32768),-32768,32767).astype("<i2").tobytes())
