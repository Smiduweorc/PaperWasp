package convert

import (
	"bytes"
	"encoding/csv"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"

	"github.com/BurntSushi/toml"
	"go.yaml.in/yaml/v3"
)

func writeJSON(output *bytes.Buffer, value any) error {
	var compact bytes.Buffer
	if err := compactJSON(&compact, value); err != nil {
		return err
	}
	if err := json.Indent(output, compact.Bytes(), "", "  "); err != nil {
		return err
	}
	output.WriteByte('\n')
	return nil
}

// writeJSONLines puts each entry of a list on its own line. Any other value is one line.
func writeJSONLines(output *bytes.Buffer, value any) error {
	list, ok := value.([]any)
	if !ok {
		list = []any{value}
	}
	for _, entry := range list {
		if err := compactJSON(output, entry); err != nil {
			return err
		}
		output.WriteByte('\n')
	}
	return nil
}

func compactJSON(output *bytes.Buffer, value any) error {
	switch typed := value.(type) {
	case number:
		output.WriteString(string(typed))
	case []any:
		output.WriteByte('[')
		for index, child := range typed {
			if index > 0 {
				output.WriteByte(',')
			}
			if err := compactJSON(output, child); err != nil {
				return err
			}
		}
		output.WriteByte(']')
	case *object:
		output.WriteByte('{')
		for index, m := range typed.members {
			if index > 0 {
				output.WriteByte(',')
			}
			if err := scalarJSON(output, m.key); err != nil {
				return err
			}
			output.WriteByte(':')
			if err := compactJSON(output, m.value); err != nil {
				return err
			}
		}
		output.WriteByte('}')
	default:
		return scalarJSON(output, value)
	}
	return nil
}

func scalarJSON(output *bytes.Buffer, value any) error {
	encoder := json.NewEncoder(output)
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(value); err != nil {
		return err
	}
	// Encode ends with a line break.
	output.Truncate(output.Len() - 1)
	return nil
}

func writeYAML(output *bytes.Buffer, value any) error {
	node, err := yamlNode(value)
	if err != nil {
		return err
	}
	encoder := yaml.NewEncoder(output)
	encoder.SetIndent(2)
	return errors.Join(encoder.Encode(node), encoder.Close())
}

func yamlNode(value any) (*yaml.Node, error) {
	switch typed := value.(type) {
	case number:
		tag := "!!int"
		if strings.ContainsAny(string(typed), ".eE") {
			tag = "!!float"
		}
		return &yaml.Node{Kind: yaml.ScalarNode, Tag: tag, Value: string(typed)}, nil
	case []any:
		node := &yaml.Node{Kind: yaml.SequenceNode}
		for _, child := range typed {
			childNode, err := yamlNode(child)
			if err != nil {
				return nil, err
			}
			node.Content = append(node.Content, childNode)
		}
		return node, nil
	case *object:
		node := &yaml.Node{Kind: yaml.MappingNode}
		for _, m := range typed.members {
			key, err := yamlNode(m.key)
			if err != nil {
				return nil, err
			}
			child, err := yamlNode(m.value)
			if err != nil {
				return nil, err
			}
			node.Content = append(node.Content, key, child)
		}
		return node, nil
	default:
		// Encode adds quotes to text that would read as something else, such as "no" or "1.0".
		node := &yaml.Node{}
		return node, node.Encode(value)
	}
}

// writeTOML puts a list under "items", because a TOML file is always a table. Keys come out
// sorted, and members without a value are left out: TOML has no null.
func writeTOML(output *bytes.Buffer, value any) error {
	table, ok := value.(*object)
	if !ok {
		table = &object{}
		table.set("items", value)
	}
	converted, err := tomlFrom(table)
	if err != nil {
		return err
	}
	encoder := toml.NewEncoder(output)
	encoder.Indent = ""
	return encoder.Encode(converted)
}

func tomlFrom(value any) (any, error) {
	switch typed := value.(type) {
	case nil:
		return nil, errors.New("TOML has no null, and a list cannot leave one out")
	case number:
		if integer, err := strconv.ParseInt(string(typed), 10, 64); err == nil {
			return integer, nil
		}
		if !strings.ContainsAny(string(typed), ".eE") {
			return nil, fmt.Errorf("%s is too large for TOML", typed)
		}
		return strconv.ParseFloat(string(typed), 64)
	case []any:
		list := make([]any, len(typed))
		for index, child := range typed {
			var err error
			if list[index], err = tomlFrom(child); err != nil {
				return nil, err
			}
		}
		return list, nil
	case *object:
		table := make(map[string]any, len(typed.members))
		for _, m := range typed.members {
			if m.value == nil {
				continue
			}
			child, err := tomlFrom(m.value)
			if err != nil {
				return nil, err
			}
			table[m.key] = child
		}
		return table, nil
	default:
		return value, nil
	}
}

func writeCSV(output *bytes.Buffer, value any) error {
	return writeTable(output, value, ',')
}

func writeTSV(output *bytes.Buffer, value any) error {
	return writeTable(output, value, '\t')
}

// writeTable writes one row per object of a list. Columns come in the order they first appear.
func writeTable(output *bytes.Buffer, value any, comma rune) error {
	rows, err := csvRows(value)
	if err != nil {
		return err
	}
	columns := &object{}
	for _, row := range rows {
		for _, m := range row.members {
			columns.set(m.key, nil)
		}
	}
	if len(columns.members) == 0 {
		return errors.New("there are no columns")
	}

	writer := csv.NewWriter(output)
	writer.Comma = comma
	record := make([]string, len(columns.members))
	for index, column := range columns.members {
		record[index] = column.key
	}
	if err := writer.Write(record); err != nil {
		return err
	}
	for _, row := range rows {
		for index, column := range columns.members {
			cell, _ := row.get(column.key)
			if record[index], err = plainText(cell); err != nil {
				return err
			}
		}
		if err := writer.Write(record); err != nil {
			return err
		}
	}
	writer.Flush()
	return writer.Error()
}

// csvRows looks for the list of objects: the value itself, or the only member of an object,
// at any level, as in <orders><order/><order/></orders>. Attributes on the way are dropped,
// because a table has no place for them. Anything else is a single row.
func csvRows(value any) ([]*object, error) {
	for {
		if list, ok := value.([]any); ok {
			rows := make([]*object, len(list))
			for index, item := range list {
				row, ok := item.(*object)
				if !ok {
					row = &object{}
					row.set("value", item)
				}
				rows[index] = row
			}
			return rows, nil
		}
		table, ok := value.(*object)
		if !ok {
			return nil, errors.New("a table needs a list or an object")
		}
		inner, found := onlyContainer(table)
		if !found {
			return []*object{table}, nil
		}
		value = inner
	}
}

func onlyContainer(table *object) (any, bool) {
	var inner any
	for _, m := range table.members {
		if strings.HasPrefix(m.key, "@") {
			continue
		}
		if inner != nil || isPlain(m.value) {
			return nil, false
		}
		inner = m.value
	}
	return inner, inner != nil
}

// plainText writes lists and objects as JSON.
func plainText(value any) (string, error) {
	switch typed := value.(type) {
	case nil:
		return "", nil
	case string:
		return typed, nil
	case number:
		return string(typed), nil
	case bool:
		return strconv.FormatBool(typed), nil
	default:
		var output bytes.Buffer
		err := compactJSON(&output, value)
		return output.String(), err
	}
}

// writeXML reverses readXML. A value that is not an object with one member gets a <root>,
// and the entries of a list without a name are called <item>.
func writeXML(output *bytes.Buffer, value any) error {
	name := "root"
	if table, ok := value.(*object); ok && len(table.members) == 1 && !strings.HasPrefix(table.members[0].key, "@") {
		if _, isList := table.members[0].value.([]any); !isList {
			name, value = table.members[0].key, table.members[0].value
		}
	}
	output.WriteString(xml.Header)
	encoder := xml.NewEncoder(output)
	encoder.Indent("", "  ")
	if err := xmlElement(encoder, name, value); err != nil {
		return err
	}
	if err := encoder.Close(); err != nil {
		return err
	}
	output.WriteByte('\n')
	return nil
}

// Go's encoder writes names unchecked, so a key could otherwise add markup.
var notInXMLName = regexp.MustCompile(`[^\p{L}\p{N}_.:-]`)

func safeXMLName(key string) xml.Name {
	name := notInXMLName.ReplaceAllString(key, "_")
	if name == "" || !(name[0] == '_' || name[0] >= 'A' && name[0] <= 'Z' || name[0] >= 'a' && name[0] <= 'z' || name[0] >= 0x80) {
		name = "_" + name
	}
	return xml.Name{Local: name}
}

func xmlElement(encoder *xml.Encoder, name string, value any) error {
	start := xml.StartElement{Name: safeXMLName(name)}
	table, isObject := value.(*object)
	if isObject {
		for _, m := range table.members {
			if attribute, found := strings.CutPrefix(m.key, "@"); found && isPlain(m.value) {
				text, err := plainText(m.value)
				if err != nil {
					return err
				}
				start.Attr = append(start.Attr, xml.Attr{Name: safeXMLName(attribute), Value: text})
			}
		}
	}
	if err := encoder.EncodeToken(start); err != nil {
		return err
	}

	var err error
	switch typed := value.(type) {
	case *object:
		err = xmlChildren(encoder, typed)
	case []any:
		for _, child := range typed {
			if err = xmlElement(encoder, "item", child); err != nil {
				return err
			}
		}
	default:
		var text string
		if text, err = plainText(value); err == nil {
			err = encoder.EncodeToken(xml.CharData(text))
		}
	}
	if err != nil {
		return err
	}
	return encoder.EncodeToken(start.End())
}

func isPlain(value any) bool {
	switch value.(type) {
	case []any, *object:
		return false
	}
	return true
}

func xmlChildren(encoder *xml.Encoder, table *object) error {
	for _, m := range table.members {
		if strings.HasPrefix(m.key, "@") && isPlain(m.value) {
			continue
		}
		if m.key == "#text" && isPlain(m.value) {
			text, err := plainText(m.value)
			if err != nil {
				return err
			}
			if err := encoder.EncodeToken(xml.CharData(text)); err != nil {
				return err
			}
			continue
		}

		// A list is a repeated element, unless its entries are lists again.
		children, isList := m.value.([]any)
		if !isList {
			children = []any{m.value}
		}
		for _, child := range children {
			if err := xmlElement(encoder, m.key, child); err != nil {
				return err
			}
		}
	}
	return nil
}
