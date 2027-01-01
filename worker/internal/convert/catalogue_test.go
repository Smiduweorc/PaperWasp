package convert

import (
	"encoding/json"
	"os"
	"os/exec"
	"testing"
)

// The backend's list and this program's must name the same pairs.
func TestSameCatalogueAsTheBackend(t *testing.T) {
	bun, err := exec.LookPath("bun")
	if err != nil {
		t.Skip("bun is not installed")
	}
	const source = "../../../backend/src/conversions/catalogue.ts"
	if _, err := os.Stat(source); err != nil {
		t.Skip("the backend is not here")
	}
	output, err := exec.Command(bun, "-e", `
		import { findConversion, INPUT_FORMATS, TARGET_FORMATS } from "`+source+`";
		const pairs = INPUT_FORMATS.flatMap((from) =>
			TARGET_FORMATS.filter((to) => findConversion(from, to)).map((to) => [from, to]));
		console.log(JSON.stringify({ pairs, from: INPUT_FORMATS, to: TARGET_FORMATS }));`).Output()
	if err != nil {
		t.Fatal(err)
	}
	var catalogue struct {
		Pairs    [][2]string
		From, To []string
	}
	if err := json.Unmarshal(output, &catalogue); err != nil {
		t.Fatal(err)
	}

	offered := map[[2]string]bool{}
	for _, pair := range catalogue.Pairs {
		offered[pair] = true
	}
	for _, from := range catalogue.From {
		for _, to := range catalogue.To {
			if Supported(from, to) != offered[[2]string{from, to}] {
				t.Errorf("%s to %s: worker %t, backend %t", from, to, Supported(from, to), offered[[2]string{from, to}])
			}
		}
	}
	if len(catalogue.Pairs) != 491 {
		t.Errorf("%d pairs, the end-to-end tests ran 491: run them again and change this number", len(catalogue.Pairs))
	}
}

// LaTeX can run commands and read files where somebody typesets it.
func TestLaTeXIsNeverWritten(t *testing.T) {
	for _, from := range []string{"md", "html", "rst", "org", "docx", "tex"} {
		if Supported(from, "tex") {
			t.Errorf("%s to tex is on offer", from)
		}
	}
}
