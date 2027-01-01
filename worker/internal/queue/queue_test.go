package queue

import (
	"strings"
	"testing"
)

func TestParse(t *testing.T) {
	message, err := parse([]byte(`{"taskId":"0199-ab","attempt":2,"token":"t","added":1}`))
	if err != nil || message.TaskID != "0199-ab" || message.Attempt != 2 || message.Token != "t" {
		t.Errorf("%+v, %v", message, err)
	}
	for _, body := range []string{
		"", "SECRET", "null", `{"taskId":"","attempt":1,"token":"SECRET"}`,
		`{"taskId":"../../finish","attempt":1,"token":"SECRET"}`,
		`{"taskId":"a","attempt":0,"token":"SECRET"}`, `{"taskId":"a","attempt":1}`,
		`{"taskId":"a","attempt":1,"token":"` + strings.Repeat("x", messageBytesMax) + `"}`,
	} {
		_, err := parse([]byte(body))
		if err == nil {
			t.Errorf("%.40q was accepted", body)
		} else if strings.Contains(err.Error(), "SECRET") {
			t.Errorf("the error quotes the message: %v", err)
		}
	}
}
