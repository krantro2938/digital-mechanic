package agent

import (
	"regexp"
	"strings"
)

type timingInspection uint8

const (
	timingUnknown timingInspection = iota
	timingMatches
	timingMismatch
)

var (
	timingMarkReport = regexp.MustCompile(`(?i)(?:^|[.!;\n:]\s*)(?:по результатам проверки\s+)?метки(?: (?:привода тнвд|тнвд|впрыска|установки угла))?\s+(не\s+)?совпа(?:дают|ли)\s*(?:$|[.!;,\n])`)
	timingWork       = regexp.MustCompile(`(?i)угол\p{L}*\s+(?:опережения\s+)?впрыск|угл\p{L}*\s+(?:опережения\s+)?впрыск|момент\p{L}*\s+(?:начала\s+)?(?:подачи топлива|впрыск)|метк\p{L}*\s+(?:привода\s+)?тнвд|муфт\p{L}*\s+опережения|установочн\p{L}*\s+угол`)
)

func (c *Conversation) recordTimingInspection(message string) {
	report := timingUnknown
	// Split first so the punctuation at the end of one report cannot hide another.
	for _, clause := range strings.FieldsFunc(message, func(r rune) bool { return strings.ContainsRune(".!;:\n", r) }) {
		match := timingMarkReport.FindStringSubmatch(strings.TrimSpace(clause))
		if match == nil {
			continue
		}
		current := timingMatches
		if match[1] != "" {
			current = timingMismatch
		}
		if report != timingUnknown && report != current {
			c.timingInspection = timingUnknown
			return
		}
		report = current
	}
	if report != timingUnknown {
		c.timingInspection = report
	}
}

// Acoustic evidence of a fuel-system anomaly does not establish incorrect injection timing.
func (c *Conversation) timingRepairBlock(code, conclusion string, operations []string) string {
	if code != "F08" || !timingWork.MatchString(conclusion+"\n"+strings.Join(operations, "\n")) {
		return ""
	}
	switch c.timingInspection {
	case timingMismatch:
		return ""
	case timingMatches:
		return "Метки совпадают. Регулировка угла впрыска не подтверждена, заявку на неё оформить нельзя. Отклонение по топливоподаче остаётся открытым. Продолжите проверку других причин по руководству."
	default:
		return "Перед заявкой на регулировку угла впрыска проверьте метки по руководству и сообщите: «Метки совпадают» или «Метки не совпадают»."
	}
}
