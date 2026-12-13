#!/usr/bin/env bash
# HLS (.m3u8) -> local MP4
# usage: ./dl-hls.sh <m3u8-url> [output.mp4]
set -euo pipefail

URL="${1:?usage: $0 <m3u8-url> [output.mp4]}"
OUT="${2:-$(basename "${URL%.m3u8}").mp4}"

if command -v yt-dlp >/dev/null 2>&1; then
  yt-dlp \
    --concurrent-fragments 8 \
    --retries 10 --fragment-retries 10 \
    --merge-output-format mp4 \
    -o "$OUT" \
    "$URL"
else
  ffmpeg -hide_banner \
    -protocol_whitelist file,http,https,tcp,tls,crypto \
    -i "$URL" \
    -c copy -bsf:a aac_adtstoasc \
    -movflags +faststart \
    "$OUT"
fi

echo "saved: $OUT"
