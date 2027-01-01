// Matches every file. yr ends with 0 also when it could not read the file, so a scan counts
// only if this rule is in its answer.
rule paperwasp_control {
	condition: true
}

// Pictures, sound and films have no programs in them. The check follows the header from its
// usual text, so that a file that only mentions this text is not a finding.
rule windows_program_inside {
	strings:
		$stub = "This program cannot be run in DOS mode"
	condition:
		for any i in (1..#stub) : (
			@stub[i] >= 0x4e and
			uint16(@stub[i] - 0x4e) == 0x5a4d and
			uint32(@stub[i] - 0x4e + uint32(@stub[i] - 0x4e + 0x3c)) == 0x00004550
		)
}

rule linux_program_inside {
	strings:
		$elf = { 7F 45 4C 46 (01 | 02) (01 | 02) 01 ?? 00 00 00 00 00 00 00 00 (01 | 02 | 03) 00 ?? 00 01 00 00 00 }
	condition:
		$elf
}
