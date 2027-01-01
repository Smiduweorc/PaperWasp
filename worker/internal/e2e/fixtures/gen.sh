set -e
cd /fx
cat > md.md <<'M'
# Report

Hello **world**, with [a link](https://example.invalid) and *stress*.

| Name | Count |
| ---- | ----- |
| Ana  | 1     |
| Bjorn | 2    |

## Second part

- one
- two

## Third part

The end.
M
python3 --version >/dev/null 2>&1 || true
pandoc -s md.md -o html.html --metadata title=Report
pandoc -s md.md -o rst.rst; pandoc -s md.md -o org.org; pandoc -s md.md -o tex.tex
pandoc md.md -o docx.docx; pandoc md.md -o pptx.pptx; pandoc md.md -o epub.epub --metadata title=Report
printf 'Name,Count,When\nAna,1,2026-01-02\nBj\303\266rn,2.5,2026-01-03\n' > csv.csv
so() { soffice --headless -env:UserInstallation=file:///tmp/p --convert-to "$1" --outdir /tmp/o "$2" >/dev/null 2>&1; }
so odt docx.docx; so doc docx.docx; so rtf docx.docx
so xlsx csv.csv; so xls csv.csv; so ods csv.csv; so odp pptx.pptx; so ppt pptx.pptx; 
so pdf pptx.pptx
for f in /tmp/o/*; do cp $f /fx/${f##*.}.${f##*.}; done

# Audio, video, subtitle and table samples.
f() { ffmpeg -nostdin -v error -y "$@"; }
v() { f -f lavfi -i testsrc2=size=176x144:rate=25:duration=1 -f lavfi -i sine=duration=1:sample_rate=8000 -shortest "$@"; }
a() { f -f lavfi -i sine=duration=1 "$@"; }
v -c:v libx264 -c:a aac ts.ts
v -c:v flv -c:a aac flv.flv
v -c:v wmv2 -c:a wmav2 -f asf wmv.wmv
v -c:v mpeg2video -c:a mp2 -f vob mpg.mpg
v -c:v libx264 -c:a aac -f 3gp 3gp.3gp
v -c:v libtheora -c:a libvorbis -f ogg ogv.ogv
a -c:a aac -f adts aac.aac
a -c:a pcm_s16be -t 0.5 aiff.aiff
a -c:a ac3 ac3.ac3
a -c:a wmav2 -f asf wma.wma
a -ar 8000 -c:a libopencore_amrnb -b:a 12.2k amr.amr
a -c:a pcm_s16le -t 0.5 caf.caf
a -c:a aac -f ipod m4b.m4b
a -c:a libopus -f matroska mka.mka
printf '1\n00:00:00,000 --> 00:00:01,000\nHello\n\n2\n00:00:01,500 --> 00:00:02,000\nBj\303\266rn\n' > srt.srt
f -i srt.srt vtt.vtt
f -i srt.srt ass.ass
printf 'Name\tCount\nAna\t1\nBj\303\266rn\t2.5\n' > tsv.tsv
printf '{"Name":"Ana","Count":1}\n{"Name":"Bj\303\266rn","Count":2.5}\n' > jsonl.jsonl
