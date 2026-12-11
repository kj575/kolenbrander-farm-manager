# FM360 training video for the supervisor

`FM360-Levy-guide.mp4` (about 4½ minutes, phone format) walks through a supervisor's day in FM360:
sign in, soil check, clock-in with the face check, absences, daily tasks, the approved irrigation program,
start/stop irrigation, daily report, rain, problems, spraying, fertiliser, clock-out and working without signal.

It is recorded from the FM360 **demo** (no real farm data). To record it again after the app changes:

```bash
cd app && npm run build && npx vite preview --port 4173 &      # demo build (no Supabase settings)
pip install piper-tts                                            # narration voice (natural, offline)
curl -LO https://github.com/rhasspy/piper/releases/download/v0.0.2/voice-en-us-lessac-medium.tar.gz && tar xzf voice-en-us-lessac-medium.tar.gz
export PIPER_MODEL=$PWD/en-us-lessac-medium.onnx
mkdir -p /tmp/v && cp docs/video/meter*.jpg /tmp/v/ && node docs/video/record-levy-guide.mjs /tmp/v
# then crop the phone screen (crop=390:664:0:0, scale 2×) and mix the narration (scenes.json) in with ffmpeg
```
