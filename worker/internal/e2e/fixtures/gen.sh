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
pandoc md.md -o docx.docx; pandoc md.md -o pptx.pptx; pandoc md.md -o epub.epub --metadata title=Report
printf 'Name,Count,When\nAna,1,2026-01-02\nBj\303\266rn,2.5,2026-01-03\n' > csv.csv
so() { soffice --headless -env:UserInstallation=file:///tmp/p --convert-to "$1" --outdir /tmp/o "$2" >/dev/null 2>&1; }
so odt docx.docx; so doc docx.docx; so rtf docx.docx
so xlsx csv.csv; so xls csv.csv; so ods csv.csv; so odp pptx.pptx; so ppt pptx.pptx; 
so pdf pptx.pptx
for f in /tmp/o/*; do cp $f /fx/${f##*.}.${f##*.}; done
