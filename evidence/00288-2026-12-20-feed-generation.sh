#!/usr/bin/env bash
# Makes the three feeds with the kit's own command arrays and the installed ffmpeg-static, then
# reads them with the system ffprobe, which shares nothing with the kit's own y4m reader.
# usage: feeds.sh <install node_modules> <out dir>   (from the root of a checkout)
set -u
INSTALL=$1; OUT=$2; ROOT=$(pwd -P); mkdir -p "$OUT"
echo "head: $(git rev-parse HEAD)"
echo "ffmpeg-static: $("$INSTALL/ffmpeg-static/ffmpeg" -version | head -1 | cut -c1-60)"
echo "reader: $(ffprobe -version | head -1 | cut -c1-40)"
cat > "$OUT/make.mjs" <<JS
import { spawnSync } from 'node:child_process';
const k = await import('$ROOT/skills/playwright-camera-mask-testing/smoke/kit.mjs');
const ffmpeg = '$INSTALL/ffmpeg-static/ffmpeg';
for (const [name, command] of [
  ['person', k.stillFeed(k.PERSON, '$OUT/person.y4m')],
  ['empty-scene', k.stillFeed(k.OFFICE, '$OUT/empty-scene.y4m')],
  ['moving-subject', k.movingFeed(k.PERSON, '$OUT/moving-subject.y4m')],
  ['dead-feed', k.deadFeed(k.PERSON, '$OUT/dead-feed.y4m')],
]) {
  const made = spawnSync(ffmpeg, ['-y', '-v', 'error', ...command]);
  console.log(name + ': ffmpeg ' + command.join(' ') + ' [exit ' + made.status + ']');
}
JS
node "$OUT/make.mjs" | sed "s#$ROOT#<checkout>#g; s#$OUT#<out>#g"
echo
for n in person empty-scene moving-subject dead-feed; do
  echo "$n.y4m: $(head -c 80 "$OUT/$n.y4m" | head -1), $(stat -c %s "$OUT/$n.y4m") bytes"
  echo "  ffprobe: $(ffprobe -v error -count_frames -select_streams v:0 -show_entries stream=width,height,pix_fmt,r_frame_rate,nb_read_frames -of csv=p=0 "$OUT/$n.y4m")  (width,height,pix_fmt,rate,frames read)"
  echo "  distinct frames of 30 (by md5 of each decoded frame): $(ffmpeg -v error -i "$OUT/$n.y4m" -f framemd5 - | grep -v '^#' | awk '{print $NF}' | sort -u | wc -l)"
done
echo
echo "contact sheet of moving-subject.y4m, frames 0, 2, 4, ... 28 (five per row, each 320x240): moving-feed-frames.png"
ffmpeg -y -v error -i "$OUT/moving-subject.y4m" -vf "select='not(mod(n\,2))',scale=320:240,tile=5x3" -frames:v 1 "$OUT/moving-feed-frames.png"
rm -f "$OUT"/person.y4m "$OUT"/empty-scene.y4m "$OUT"/moving-subject.y4m "$OUT"/dead-feed.y4m
