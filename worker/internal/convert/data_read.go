package convert

import (
	"bytes"
	"encoding/csv"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"math"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/BurntSushi/toml"
	"go.yaml.in/yaml/v3"
	"golang.org/x/net/html/charset"
)

func readJSON(content []byte) (any, error) {
	decoder := json.NewDecoder(bytes.NewReader(content))
	decoder.UseNumber()
	value, err := jsonValue(decoder, &budget{}, 0)
	if err != nil {
		return nil, err
	}
	if _, err := decoder.Token(); !errors.Is(err, io.EOF) {
		return nil, errMoreData
	}
	return value, nil
}

// readJSONLines makes a list of the values, which need not stand on lines of their own.
func readJSONLines(content []byte) (any, error) {
	decoder := json.NewDecoder(bytes.NewReader(content))
	decoder.UseNumber()
	left := &budget{}
	list := []any{}
	for decoder.More() {
		value, err := jsonValue(decoder, left, 1)
		if err != nil {
			return nil, err
		}
		list = append(list, value)
	}
	// More is also false before a stray closing bracket.
	if _, err := decoder.Token(); !errors.Is(err, io.EOF) {
		return nil, errMoreData
	}
	if len(list) == 0 {
		return nil, errors.New("the file is empty")
	}
	return list, nil
}

func jsonValue(decoder *json.Decoder, left *budget, depth int) (any, error) {
	if err := left.spend(depth); err != nil {
		return nil, err
	}
	token, err := decoder.Token()
	if err != nil {
		return nil, err
	}
	if value, ok := token.(json.Number); ok {
		return number(value), nil
	}
	delimiter, ok := token.(json.Delim)
	if !ok {
		return token, nil
	}

	if delimiter == '[' {
		list := []any{}
		for decoder.More() {
			value, err := jsonValue(decoder, left, depth+1)
			if err != nil {
				return nil, err
			}
			list = append(list, value)
		}
		_, err := decoder.Token()
		return list, err
	}
	result := &object{}
	for decoder.More() {
		key, err := decoder.Token()
		if err != nil {
			return nil, err
		}
		value, err := jsonValue(decoder, left, depth+1)
		if err != nil {
			return nil, err
		}
		result.set(key.(string), value)
	}
	_, err = decoder.Token()
	return result, err
}

// readYAML turns a file with several documents into a list of them.
func readYAML(content []byte) (any, error) {
	decoder := yaml.NewDecoder(bytes.NewReader(content))
	left := &budget{}
	documents := []any{}
	for {
		var node yaml.Node
		err := decoder.Decode(&node)
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, err
		}
		value, err := yamlValue(&node, left, 0)
		if err != nil {
			return nil, err
		}
		documents = append(documents, value)
	}
	switch len(documents) {
	case 0:
		return nil, errors.New("the file is empty")
	case 1:
		return documents[0], nil
	default:
		return documents, nil
	}
}

func yamlValue(node *yaml.Node, left *budget, depth int) (any, error) {
	if err := left.spend(depth); err != nil {
		return nil, err
	}
	switch node.Kind {
	case yaml.DocumentNode:
		return yamlValue(node.Content[0], left, depth+1)
	// An alias to one of its own parents runs into the depth limit.
	case yaml.AliasNode:
		return yamlValue(node.Alias, left, depth+1)
	case yaml.ScalarNode:
		return yamlScalar(node)
	case yaml.SequenceNode:
		list := make([]any, 0, len(node.Content))
		for _, child := range node.Content {
			value, err := yamlValue(child, left, depth+1)
			if err != nil {
				return nil, err
			}
			list = append(list, value)
		}
		return list, nil
	case yaml.MappingNode:
		return yamlMapping(node, left, depth)
	}
	return nil, fmt.Errorf("line %d: unknown kind of value", node.Line)
}

func yamlMapping(node *yaml.Node, left *budget, depth int) (any, error) {
	result := &object{}
	merged := &object{}
	for index := 0; index+1 < len(node.Content); index += 2 {
		key, child := node.Content[index], node.Content[index+1]
		value, err := yamlValue(child, left, depth+1)
		if err != nil {
			return nil, err
		}
		if key.Kind == yaml.AliasNode {
			key = key.Alias
		}
		if key.Kind != yaml.ScalarNode {
			return nil, fmt.Errorf("line %d: a key must be a plain value", key.Line)
		}
		if key.Tag != "!!merge" {
			result.set(key.Value, value)
			continue
		}

		sources, isList := value.([]any)
		if !isList {
			sources = []any{value}
		}
		for _, source := range sources {
			mapping, ok := source.(*object)
			if !ok {
				return nil, fmt.Errorf("line %d: only a mapping can be merged", key.Line)
			}
			for _, m := range mapping.members {
				if _, exists := merged.get(m.key); !exists {
					merged.set(m.key, m.value)
				}
			}
		}
	}
	// The mapping's own keys win over merged ones, wherever "<<" stands.
	for _, m := range merged.members {
		if _, exists := result.get(m.key); !exists {
			result.set(m.key, m.value)
		}
	}
	return result, nil
}

func yamlScalar(node *yaml.Node) (any, error) {
	switch node.ShortTag() {
	case "!!null":
		return nil, nil
	case "!!bool":
		var value bool
		err := node.Decode(&value)
		return value, err
	case "!!int":
		if json.Valid([]byte(node.Value)) {
			return number(node.Value), nil
		}
		var value int64
		if err := node.Decode(&value); err != nil {
			return node.Value, nil
		}
		return number(strconv.FormatInt(value, 10)), nil
	case "!!float":
		if json.Valid([]byte(node.Value)) {
			return number(node.Value), nil
		}
		var value float64
		if err := node.Decode(&value); err != nil {
			return nil, err
		}
		return float(value), nil
	default:
		// Dates, binary data and unknown tags stay as they are written.
		return node.Value, nil
	}
}

// float returns the text for infinity and "not a number", which JSON numbers cannot hold.
func float(value float64) any {
	if math.IsInf(value, 0) || math.IsNaN(value) {
		return strconv.FormatFloat(value, 'g', -1, 64)
	}
	encoded, err := json.Marshal(value)
	if err != nil {
		panic(err)
	}
	return number(encoded)
}

// readTOML sorts keys by name, because the library returns maps.
func readTOML(content []byte) (any, error) {
	var table map[string]any
	if _, err := toml.NewDecoder(bytes.NewReader(content)).Decode(&table); err != nil {
		return nil, err
	}
	return tomlValue(table, &budget{}, 0)
}

func tomlValue(value any, left *budget, depth int) (any, error) {
	if err := left.spend(depth); err != nil {
		return nil, err
	}
	switch typed := value.(type) {
	case int64:
		return number(strconv.FormatInt(typed, 10)), nil
	case float64:
		return float(typed), nil
	case time.Time:
		return tomlTime(typed), nil
	case map[string]any:
		keys := make([]string, 0, len(typed))
		for key := range typed {
			keys = append(keys, key)
		}
		slices.Sort(keys)
		result := &object{}
		for _, key := range keys {
			child, err := tomlValue(typed[key], left, depth+1)
			if err != nil {
				return nil, err
			}
			result.set(key, child)
		}
		return result, nil
	case []map[string]any:
		list := make([]any, len(typed))
		for index, table := range typed {
			list[index] = table
		}
		return tomlValue(list, left, depth)
	case []any:
		list := make([]any, len(typed))
		for index, child := range typed {
			var err error
			if list[index], err = tomlValue(child, left, depth+1); err != nil {
				return nil, err
			}
		}
		return list, nil
	default:
		return value, nil
	}
}

// The library marks TOML's local dates and times with these location names.
func tomlTime(value time.Time) string {
	switch value.Location().String() {
	case "datetime-local":
		return value.Format("2006-01-02T15:04:05.999999999")
	case "date-local":
		return value.Format(time.DateOnly)
	case "time-local":
		return value.Format("15:04:05.999999999")
	default:
		return value.Format(time.RFC3339Nano)
	}
}

func readCSV(content []byte) (any, error) {
	firstLine, _, _ := bytes.Cut(content, []byte("\n"))
	return readTable(content, delimiter(firstLine))
}

func readTSV(content []byte) (any, error) {
	return readTable(content, '\t')
}

// readTable makes one object per row, with the names from the first row. All values are text.
func readTable(content []byte, comma rune) (any, error) {
	reader := csv.NewReader(bytes.NewReader(content))
	reader.Comma = comma
	reader.ReuseRecord = true

	record, err := reader.Read()
	if err != nil {
		return nil, err
	}
	header := slices.Clone(record)
	seen := map[string]bool{}
	for _, name := range header {
		if name == "" || seen[name] {
			return nil, fmt.Errorf("the first row must name every column once, but %q is empty or repeated", name)
		}
		seen[name] = true
	}

	left := &budget{}
	rows := []any{}
	for {
		record, err := reader.Read()
		if errors.Is(err, io.EOF) {
			return rows, nil
		}
		if err != nil {
			return nil, err
		}
		row := &object{}
		for index, name := range header {
			if err := left.spend(0); err != nil {
				return nil, err
			}
			row.set(name, record[index])
		}
		rows = append(rows, row)
	}
}

func delimiter(firstLine []byte) rune {
	best, count := ',', bytes.Count(firstLine, []byte(","))
	for _, candidate := range []rune{';', '\t'} {
		if found := bytes.Count(firstLine, []byte(string(candidate))); found > count {
			best, count = candidate, found
		}
	}
	return best
}

type xmlOpen struct {
	name   string
	object *object
	text   strings.Builder
}

// readXML returns an object with the root element as its only member. Attributes become
// "@name", text next to other content becomes "#text", and repeated elements a list.
func readXML(content []byte) (any, error) {
	decoder := xml.NewDecoder(bytes.NewReader(content))
	decoder.CharsetReader = charset.NewReaderLabel
	left := &budget{}
	document := &object{}
	open := []*xmlOpen{}

	for {
		// Raw keeps prefixes as written. In return, matching end tags is up to this loop.
		token, err := decoder.RawToken()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, err
		}
		if err := left.spend(len(open)); err != nil {
			return nil, err
		}
		switch typed := token.(type) {
		case xml.Directive:
			// The parser would leave entities unexpanded. Refusing them says so.
			if bytes.Contains(typed, []byte("<!ENTITY")) {
				return nil, errors.New("entity declarations are not allowed")
			}
		case xml.StartElement:
			if len(open) == 0 && len(document.members) > 0 {
				return nil, errMoreData
			}
			element := &xmlOpen{name: xmlName(typed.Name), object: &object{}}
			for _, attribute := range typed.Attr {
				element.object.set("@"+xmlName(attribute.Name), attribute.Value)
			}
			open = append(open, element)
		case xml.CharData:
			if len(open) > 0 {
				open[len(open)-1].text.Write(typed)
			} else if len(bytes.TrimSpace(typed)) > 0 {
				return nil, errors.New("text outside the root element")
			}
		case xml.EndElement:
			if len(open) == 0 || open[len(open)-1].name != xmlName(typed.Name) {
				return nil, fmt.Errorf("unexpected end of <%s>", xmlName(typed.Name))
			}
			element := open[len(open)-1]
			open = open[:len(open)-1]
			parent := document
			if len(open) > 0 {
				parent = open[len(open)-1].object
			}
			addChild(parent, element.name, element.value())
		}
	}
	if len(open) > 0 || len(document.members) == 0 {
		return nil, errors.New("the root element is missing or not closed")
	}
	return document, nil
}

func xmlName(name xml.Name) string {
	if name.Space == "" {
		return name.Local
	}
	return name.Space + ":" + name.Local
}

func (e *xmlOpen) value() any {
	text := e.text.String()
	if len(e.object.members) == 0 {
		return text
	}
	if trimmed := strings.TrimSpace(text); trimmed != "" {
		e.object.set("#text", trimmed)
	}
	return e.object
}

func addChild(parent *object, name string, value any) {
	existing, exists := parent.get(name)
	if !exists {
		parent.set(name, value)
		return
	}
	// Only this function makes lists while reading XML, so a list means "repeated".
	if list, isList := existing.([]any); isList {
		parent.set(name, append(list, value))
		return
	}
	parent.set(name, []any{existing, value})
}
