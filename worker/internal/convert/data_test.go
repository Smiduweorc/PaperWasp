package convert

import (
	"bytes"
	"errors"
	"strings"
	"testing"
)

func through(t *testing.T, from, to, input string) (string, error) {
	t.Helper()
	content := []byte(input)
	if from != "xml" {
		var err error
		if content, err = toUTF8(content); err != nil {
			return "", err
		}
	}
	value, err := dataReaders[from](content)
	if err != nil {
		return "", err
	}
	var output bytes.Buffer
	err = dataWriters[to](&output, value)
	return output.String(), err
}

func TestDataConversions(t *testing.T) {
	cases := []struct{ name, from, to, input, want string }{
		{"key order and long numbers survive", "json", "yaml", `{"z":12345678901234567890,"a":1.50}`, "z: 12345678901234567890\na: 1.50\n"},
		{"text that looks like something else is quoted", "json", "yaml", `["no","1","1.0","null","2026-01-01"]`, "- \"no\"\n- \"1\"\n- \"1.0\"\n- \"null\"\n- \"2026-01-01\"\n"},
		{"repeated key: the last one counts", "json", "yaml", `{"a":1,"a":2}`, "a: 2\n"},
		{"empty containers", "json", "yaml", `{"a":[],"b":{}}`, "a: []\nb: {}\n"},
		{"markup is not escaped", "yaml", "json", "a: <b>&", "{\n  \"a\": \"<b>&\"\n}\n"},
		{"yaml types", "yaml", "json", "a: 0x1F\nb: .inf\nc: ~\nd: 2026-01-02\ne: 1e3\n1: x", "{\n  \"a\": 31,\n  \"b\": \"+Inf\",\n  \"c\": null,\n  \"d\": \"2026-01-02\",\n  \"e\": 1e3,\n  \"1\": \"x\"\n}\n"},
		{"yaml merge keys", "yaml", "json", "base: &b {x: 1, y: 2}\nnew:\n  <<: *b\n  y: 3", "{\n  \"base\": {\n    \"x\": 1,\n    \"y\": 2\n  },\n  \"new\": {\n    \"y\": 3,\n    \"x\": 1\n  }\n}\n"},
		{"several yaml documents become a list", "yaml", "json", "a: 1\n---\nb: 2", "[\n  {\n    \"a\": 1\n  },\n  {\n    \"b\": 2\n  }\n]\n"},
		{"toml dates", "toml", "json", "a = 2026-01-02\nb = 07:32:00\nc = 2026-01-02T07:32:00\nd = 2026-01-02T07:32:00Z", "{\n  \"a\": \"2026-01-02\",\n  \"b\": \"07:32:00\",\n  \"c\": \"2026-01-02T07:32:00\",\n  \"d\": \"2026-01-02T07:32:00Z\"\n}\n"},
		{"toml leaves null out", "json", "toml", `{"b":null,"a":1}`, "a = 1\n"},
		{"toml wraps a list", "json", "toml", `[1,2]`, "items = [1, 2]\n"},
		{"csv columns from all rows", "json", "csv", `[{"a":1},{"b":"x,\"y\"","a":true}]`, "a,b\n1,\ntrue,\"x,\"\"y\"\"\"\n"},
		{"csv nested value", "json", "csv", `[{"a":[1,{"b":2}]}]`, "a\n\"[1,{\"\"b\"\":2}]\"\n"},
		{"csv with semicolons", "csv", "json", "a;b\n1,5;2\n", "[\n  {\n    \"a\": \"1,5\",\n    \"b\": \"2\"\n  }\n]\n"},
		{"csv from Excel, Windows-1252", "csv", "json", "a\nBj\xf6rn\n", "[\n  {\n    \"a\": \"Bj\u00f6rn\"\n  }\n]\n"},
		{"csv with only a header", "csv", "json", "a,b\n", "[]\n"},
		{"byte order mark", "csv", "json", "\xef\xbb\xbfa\n1\n", "[\n  {\n    \"a\": \"1\"\n  }\n]\n"},
		{"UTF-16", "json", "yaml", "\xff\xfe[\x001\x00]\x00", "- 1\n"},
		{"xml attributes, repeats and text", "xml", "json", `<a x="1"><b>1</b><b/>tail</a>`, "{\n  \"a\": {\n    \"@x\": \"1\",\n    \"b\": [\n      \"1\",\n      \"\"\n    ],\n    \"#text\": \"tail\"\n  }\n}\n"},
		{"xml prefixes stay", "xml", "json", `<p:a xmlns:p="u"/>`, "{\n  \"p:a\": {\n    \"@xmlns:p\": \"u\"\n  }\n}\n"},
		{"xml names itself Latin-1", "xml", "json", "<?xml version=\"1.0\" encoding=\"ISO-8859-1\"?><a>caf\xe9</a>", "{\n  \"a\": \"caf\u00e9\"\n}\n"},
		{"keys cannot add markup", "json", "xml", `{"r":{"a><evil/>":"<x>&","1 b":2}}`, "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<r>\n  <a__evil__>&lt;x&gt;&amp;</a__evil__>\n  <_1_b>2</_1_b>\n</r>\n"},
		{"xml rows to a table", "xml", "csv", `<rows year="1"><row id="1"><n>A</n></row><row id="2"><n>B</n></row></rows>`, "@id,n\n1,A\n2,B\n"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got, err := through(t, c.from, c.to, c.input)
			if err != nil {
				t.Fatal(err)
			}
			if got != c.want {
				t.Errorf("got\n%s\nwant\n%s", got, c.want)
			}
		})
	}
}

func TestDataRoundTrips(t *testing.T) {
	const document = `{"order":{"@id":"7","line":["a","b"],"note":"x"}}`
	yaml, err := through(t, "json", "yaml", document)
	if err != nil {
		t.Fatal(err)
	}
	back, err := through(t, "yaml", "json", yaml)
	if err != nil || strings.Join(strings.Fields(back), "") != document {
		t.Errorf("yaml: %s, %v", back, err)
	}
	xml, err := through(t, "json", "xml", document)
	if err != nil {
		t.Fatal(err)
	}
	back, err = through(t, "xml", "json", xml)
	if err != nil || strings.Join(strings.Fields(back), "") != document {
		t.Errorf("xml: %s, %v", back, err)
	}
}

func TestDataRefusals(t *testing.T) {
	cases := []struct{ name, from, to, input string }{
		{"empty json", "json", "yaml", ""},
		{"second json value", "json", "yaml", "1 2"},
		{"json too deep", "json", "yaml", strings.Repeat("[", 300) + strings.Repeat("]", 300)},
		{"yaml alias to itself", "yaml", "json", "a: &a [*a]"},
		{"yaml mapping as key", "yaml", "json", "? {a: 1}\n: 2"},
		{"empty yaml", "yaml", "json", ""},
		{"xml entity", "xml", "json", `<!DOCTYPE a [<!ENTITY b "c">]><a>&b;</a>`},
		{"xml unknown entity", "xml", "json", `<a>&b;</a>`},
		{"xml crossed tags", "xml", "json", `<a><b></a></b>`},
		{"xml not closed", "xml", "json", `<a><b></b>`},
		{"xml second root", "xml", "json", `<a/><b/>`},
		{"csv row too long", "csv", "json", "a,b\n1,2,3\n"},
		{"csv repeated column", "csv", "json", "a,a\n1,2\n"},
		{"empty csv", "csv", "json", ""},
		{"table from a number", "json", "csv", "1"},
		{"table from an empty list", "json", "csv", "[]"},
		{"toml null in a list", "json", "toml", "[null]"},
		{"toml number too large", "json", "toml", `{"a":12345678901234567890}`},
	}
	for _, c := range cases {
		if got, err := through(t, c.from, c.to, c.input); err == nil {
			t.Errorf("%s: got %q", c.name, got)
		}
	}
}

func TestExitCodes(t *testing.T) {
	for err, want := range map[error]int{
		errInvalid: 21, errEncrypted: 22, errOutputTooLarge: 23, errOutOfMemory: 24, errors.New("other"): 20,
	} {
		if got := exitCode(refused(err)); got != want {
			t.Errorf("%v: got %d, want %d", err, got, want)
		}
	}
}
