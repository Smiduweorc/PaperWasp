package yara

import (
	"errors"
	"testing"

	"paperwasp/worker/internal/scan"
)

func TestVerdicts(t *testing.T) {
	cases := []struct {
		name, output string
		want         error
	}{
		{"clean", `{"path":"/input","rules":[{"identifier":"paperwasp_control"}]}`, nil},
		{"finding", `{"path":"/input","rules":[{"identifier":"paperwasp_control"},{"identifier":"bad"}]}`, scan.ErrInfected},
		// yr ends with 0 in these cases.
		{"could not open", "error: can't open `/input`: Permission denied (os error 13)", scan.ErrFailed},
		{"no output", "", scan.ErrFailed},
		{"cut off", `ntifier":"bad"},{"identifier":"paperwasp_control"}]}`, scan.ErrFailed},
	}
	for _, c := range cases {
		if err := verdict(c.output); !errors.Is(err, c.want) {
			t.Errorf("%s: got %v, want %v", c.name, err, c.want)
		}
	}
}
