// @bun
// src/tui.tsx
import { createComponent as _$createComponent4 } from "@opentui/solid";
import { Plugin } from "@opencode/plugin/tui";

// src/dashboard/all-sessions-dashboard.tsx
import { effect as _$effect2 } from "@opentui/solid";
import { createTextNode as _$createTextNode2 } from "@opentui/solid";
import { insertNode as _$insertNode2 } from "@opentui/solid";
import { memo as _$memo2 } from "@opentui/solid";
import { insert as _$insert2 } from "@opentui/solid";
import { createComponent as _$createComponent2 } from "@opentui/solid";
import { setProp as _$setProp2 } from "@opentui/solid";
import { createElement as _$createElement2 } from "@opentui/solid";
import { TextAttributes as TextAttributes2 } from "@opentui/core";
import { useTerminalDimensions as useTerminalDimensions2 } from "@opentui/solid";
import { createMemo as createMemo2 } from "solid-js";

// src/dashboard/format.ts
function groupDigits(value) {
  const rounded = Math.round(value);
  const sign = rounded < 0 ? "-" : "";
  const digits = Math.abs(rounded).toString();
  let out = "";
  for (let i = 0;i < digits.length; i++) {
    if (i > 0 && (digits.length - i) % 3 === 0)
      out += ",";
    out += digits[i];
  }
  return sign + out;
}
function formatTokens(value) {
  return groupDigits(value);
}
function formatPercent(ratio, digits = 1) {
  if (typeof ratio !== "number" || !Number.isFinite(ratio))
    return "n/a";
  return `${(ratio * 100).toFixed(digits)}%`;
}
var MAX_DATE_MS = 253402300799999;
function formatTimestamp(ms) {
  if (!Number.isFinite(ms) || ms <= 0 || ms > MAX_DATE_MS)
    return "n/a";
  return `${new Date(ms).toISOString().slice(0, 19).replace("T", " ")}Z`;
}
function formatClock(ms) {
  if (!Number.isFinite(ms) || ms <= 0 || ms > MAX_DATE_MS)
    return "--:--:--";
  return new Date(ms).toISOString().slice(11, 19);
}
function formatModel(ref) {
  const variant = ref.variant ? ` (variant ${ref.variant})` : "";
  return `${ref.providerID}/${ref.id}${variant}`;
}

// src/dashboard/layout.ts
function tabBarRows(tabs, activeId, layout) {
  if (layout.tier !== "narrow") {
    return [tabs.map((tab) => ({ text: `${tab.bind} ${tab.title}`, active: tab.id === activeId, marker: true }))];
  }
  return [
    tabs.map((tab) => ({ text: tab.bind, active: tab.id === activeId, marker: true })),
    [{ text: tabs.find((tab) => tab.id === activeId)?.title ?? "", active: true, marker: false }]
  ];
}
function footerHint(layout) {
  if (layout.tier === "narrow")
    return "1-5 tabs \xB7 \u2190/\u2192 \xB7 \u2191\u2193 \xB7 esc close";
  if (layout.tier === "medium")
    return "1-5 tabs \xB7 \u2190/\u2192 switch \xB7 \u2191/\u2193 scroll \xB7 esc close";
  return "1-5 tabs \xB7 \u2190/\u2192 switch \xB7 \u2191/\u2193/pgup/pgdn scroll \xB7 home/end top/bottom \xB7 esc close";
}
var HORIZONTAL_CHROME = 12;
function layoutFor(terminalWidth) {
  const safe = Number.isFinite(terminalWidth) ? Math.floor(terminalWidth) : 80;
  const contentWidth = Math.max(34, Math.min(108, safe - HORIZONTAL_CHROME));
  const tier = contentWidth >= 84 ? "wide" : contentWidth >= 56 ? "medium" : "narrow";
  return {
    tier,
    contentWidth,
    barWidth: tier === "wide" ? 14 : tier === "medium" ? 10 : 7,
    kpiColumns: tier === "narrow" ? 2 : 4
  };
}
function formatHuman(value) {
  if (!Number.isFinite(value))
    return "n/a";
  const abs = Math.abs(value);
  if (abs >= 1e6)
    return `${(value / 1e6).toFixed(abs >= 1e7 ? 0 : 1)}M`;
  if (abs >= 1e4)
    return `${(value / 1000).toFixed(abs >= 1e5 ? 0 : 1)}k`;
  return formatTokens(value);
}
function elideMiddle(value, max) {
  if (max < 4)
    return value.slice(0, Math.max(0, max));
  if (value.length <= max)
    return value;
  const keep = max - 1;
  const head = Math.ceil(keep * 0.75);
  const tail = keep - head;
  return `${value.slice(0, head)}\u2026${tail > 0 ? value.slice(value.length - tail) : ""}`;
}
function elideEnd(value, max) {
  if (value.length <= max)
    return value;
  if (max <= 1)
    return value.slice(0, max);
  return `${value.slice(0, max - 1)}\u2026`;
}
function barCells(ratio, width) {
  const safe = typeof ratio === "number" && Number.isFinite(ratio) ? ratio : 0;
  const clamped = Math.min(1, Math.max(0, safe));
  const cells = Math.max(0, Math.floor(width));
  const filled = Math.round(clamped * cells);
  return { filled, empty: Math.max(0, cells - filled) };
}
function toneForShare(share) {
  if (share >= 0.85)
    return "error";
  if (share >= 0.6)
    return "warning";
  return "success";
}
function toneForUtilization(pct) {
  if (typeof pct !== "number" || !Number.isFinite(pct))
    return "muted";
  if (pct >= 85)
    return "error";
  if (pct >= 60)
    return "warning";
  return "success";
}
function ratioOf(value, total) {
  if (!(total > 0) || !Number.isFinite(value))
    return 0;
  return value / total;
}
function kpiGrid(kpis, layout) {
  const gap = 2;
  const cellWidth = Math.max(12, Math.floor((layout.contentWidth - gap * (layout.kpiColumns - 1)) / layout.kpiColumns));
  const textWidth = cellWidth - 2;
  const fit = (kpi) => ({
    label: elideEnd(kpi.label, textWidth),
    value: elideEnd(kpi.value, textWidth),
    sub: kpi.sub === undefined ? undefined : elideEnd(kpi.sub, textWidth),
    tone: kpi.tone,
    estimate: kpi.estimate
  });
  const rows = [];
  for (let i = 0;i < kpis.length; i += layout.kpiColumns) {
    rows.push(kpis.slice(i, i + layout.kpiColumns).map(fit));
  }
  return { rows, cellWidth };
}
function wrapProse(text, width) {
  const lines = [];
  for (const paragraph of text.split(`
`)) {
    let line = "";
    for (const word of paragraph.split(/\s+/)) {
      if (word === "")
        continue;
      const candidate = line === "" ? word : `${line} ${word}`;
      if (candidate.length <= width) {
        line = candidate;
      } else {
        if (line !== "")
          lines.push(line);
        line = word.length > width ? elideMiddle(word, width) : word;
      }
    }
    if (line !== "")
      lines.push(line);
  }
  return lines;
}

// src/dashboard/table.ts
var TABLE_GAP = 2;
var sum = (widths) => widths.reduce((total, width) => total + width, 0);
var widestAboveFloor = (widths) => {
  let widest = -1;
  for (const [index, width] of widths.entries()) {
    if (width > 2 && (widest === -1 || width > widths[widest]))
      widest = index;
  }
  return widest;
};
var TABLE_GAP_TEXT = " ".repeat(TABLE_GAP);
function buildTable(specs, rows, layout) {
  const count = specs.length;
  const available = layout.contentWidth - TABLE_GAP * (count - 1);
  const natural = specs.map((spec, i) => Math.max(spec.title.length, spec.min ?? 0, ...rows.map((row) => (row[i]?.text ?? "").length)));
  let widths = [...natural];
  if (widths.reduce((sum, w) => sum + w, 0) > available) {
    const floors = specs.map((spec, i) => Math.min(widths[i], Math.max(spec.title.length, spec.min ?? 2)));
    const shrinkable = specs.map((spec, i) => spec.shrinkable !== false ? widths[i] : floors[i]);
    const shrinkableTotal = shrinkable.reduce((sum, w) => sum + w, 0);
    const fixed = specs.map((spec, i) => spec.shrinkable === false ? widths[i] : 0).reduce((sum, w) => sum + w, 0);
    const budget = Math.max(fixed + specs.length, available);
    widths = specs.map((spec, i) => {
      if (spec.shrinkable === false)
        return widths[i];
      const share = shrinkableTotal > 0 ? shrinkable[i] / shrinkableTotal : 1 / count;
      return Math.max(floors[i], Math.floor((budget - fixed) * share));
    });
    let remainder = available - widths.reduce((sum, w) => sum + w, 0);
    const order = specs.map((_, i) => i).filter((i) => specs[i].shrinkable !== false).sort((a, b) => widths[b] - widths[a]);
    for (const i of order) {
      if (remainder <= 0)
        break;
      widths[i] += 1;
      remainder -= 1;
    }
    let index = count - 1;
    while (widths.reduce((sum, w) => sum + w, 0) > available && index >= 0) {
      if (specs[index].shrinkable !== false && widths[index] > 1)
        widths[index] -= 1;
      index -= 1;
    }
    const overflow = sum(widths) - available;
    if (overflow > 0) {
      const total = sum(widths);
      widths = widths.map((width) => Math.max(2, width - Math.ceil(overflow * width / total)));
      for (let widest = widestAboveFloor(widths);widest !== -1 && sum(widths) > available; widest = widestAboveFloor(widths)) {
        widths[widest] -= 1;
      }
    }
  }
  const fitCell = (text, i) => {
    const width = widths[i];
    if (text.length <= width)
      return text;
    return specs[i].elide === "middle" ? elideMiddle(text, width) : elideEnd(text, width);
  };
  const pad = (text, i) => specs[i].align === "right" ? text.padStart(widths[i]) : text.padEnd(widths[i]);
  return {
    header: specs.map((spec, i) => pad(fitCell(spec.title, i), i)),
    columnWidths: widths,
    width: widths.reduce((sum, w) => sum + w, 0) + TABLE_GAP * Math.max(0, count - 1),
    rows: rows.map((row) => ({
      cells: row.map((cell, i) => ({
        padded: pad(fitCell(cell.text, i), i),
        tone: cell.tone ?? "base",
        bold: cell.bold ?? false
      }))
    }))
  };
}
function rowsOf(table) {
  return table.rows.map((row) => row.cells.map((cell) => cell.padded).join(TABLE_GAP_TEXT).trimEnd());
}
function tableLines(table) {
  return [table.header.join(TABLE_GAP_TEXT).trimEnd(), ...rowsOf(table)];
}

// src/dashboard/report-tables.ts
function categoriesTable(report, layout) {
  const total = report.messages.categories.reduce((sum, entry) => sum + entry.estimatedTokens, 0);
  const specs = [
    { title: "category", align: "left", min: 8 },
    { title: "parts", align: "right", shrinkable: false },
    { title: "tok (est)", align: "right", shrinkable: false },
    ...layout.tier === "narrow" ? [] : [{ title: "% msgs", align: "right", shrinkable: false }]
  ];
  const rows = report.messages.categories.filter((entry) => entry.parts > 0 || entry.estimatedTokens > 0).map((entry) => {
    const share = ratioOf(entry.estimatedTokens, total);
    const cells = [
      { text: entry.category, tone: "base" },
      { text: String(entry.parts), tone: "muted" },
      { text: formatTokens(entry.estimatedTokens), tone: "base" }
    ];
    if (layout.tier !== "narrow")
      cells.push({ text: formatPercent(share), tone: toneForShare(share) });
    return cells;
  });
  return buildTable(specs, rows, layout);
}
function toolSchemaTable(report, layout) {
  const total = report.tools.estimatedTokens;
  const specs = [
    { title: "#", align: "right", shrinkable: false },
    { title: "tool", align: "left", min: 8, elide: "middle" },
    { title: "tok (est)", align: "right", shrinkable: false },
    ...layout.tier === "narrow" ? [] : [
      { title: "% tools", align: "right", shrinkable: false },
      ...layout.tier === "wide" ? [
        { title: "props", align: "right", shrinkable: false },
        { title: "group", align: "left", min: 5, elide: "end" }
      ] : []
    ]
  ];
  const rows = report.tools.ranked.map((tool, index) => {
    const share = ratioOf(tool.estimatedTokens, total);
    const group = tool.group.kind === "mcp-server" ? `mcp:${tool.group.name}?` : "other";
    const cells = [
      { text: String(index + 1), tone: "muted" },
      { text: tool.id, tone: index === 0 ? "accent" : "base", bold: index === 0 },
      { text: formatTokens(tool.estimatedTokens), tone: "base" }
    ];
    if (layout.tier !== "narrow") {
      cells.push({ text: formatPercent(share), tone: toneForShare(share) });
      if (layout.tier === "wide") {
        cells.push({ text: String(tool.schemaProperties), tone: "muted" });
        cells.push({ text: group, tone: "muted" });
      }
    }
    return cells;
  });
  return buildTable(specs, rows, layout);
}
function toolGroupsBlock(report, layout) {
  if (report.tools.groups.length <= 1)
    return [];
  const labelWidth = Math.max(...report.tools.groups.map((group) => group.name.length));
  const valueWidth = Math.max(6, ...report.tools.groups.map((group) => formatHuman(group.estimatedTokens).length));
  return report.tools.groups.map((group) => ({
    label: elideEnd(group.name, Math.max(labelWidth, 8)).padEnd(Math.max(labelWidth, 8)),
    bar: barCells(group.share, layout.barWidth),
    value: formatHuman(group.estimatedTokens).padStart(valueWidth),
    percent: formatPercent(group.share).padStart(6),
    note: layout.tier === "narrow" ? "" : `${group.tools} tools`,
    tone: "accent"
  }));
}
function toolIOTable(report, layout) {
  const io = report.tools.io;
  const specs = [
    { title: "tool", align: "left", min: 8, elide: "middle" },
    ...layout.tier === "narrow" ? [] : [
      { title: "calls", align: "right", shrinkable: false },
      { title: "results", align: "right", shrinkable: false }
    ],
    { title: "tok (est)", align: "right", shrinkable: false }
  ];
  const rows = io.ranked.map((entry, index) => {
    const cells = [{ text: entry.name, tone: index === 0 ? "accent" : "base" }];
    if (layout.tier !== "narrow") {
      cells.push({ text: `${entry.calls}x`, tone: "muted" });
      cells.push({ text: `${entry.results}x`, tone: "muted" });
    }
    cells.push({ text: formatTokens(entry.estimatedTokens), tone: "base" });
    return cells;
  });
  return buildTable(specs, rows, layout);
}
function rolesTable(report, layout) {
  const specs = [
    { title: "role", align: "left" },
    { title: "msgs", align: "right", shrinkable: false },
    { title: "parts", align: "right", shrinkable: false },
    { title: "tok (est)", align: "right", shrinkable: false },
    ...layout.tier === "wide" ? [{ title: "chars", align: "right", shrinkable: false }] : []
  ];
  const rows = report.messages.byRole.map((role) => {
    const cells = [
      { text: role.role, tone: "base" },
      { text: String(role.messages), tone: "muted" },
      { text: String(role.parts), tone: "muted" },
      { text: formatTokens(role.estimatedTokens), tone: "base" }
    ];
    if (layout.tier === "wide")
      cells.push({ text: formatTokens(role.characters), tone: "muted" });
    return cells;
  });
  return buildTable(specs, rows, layout);
}
function partTypesTable(report, layout) {
  const specs = [
    { title: "part type", align: "left" },
    { title: "parts", align: "right", shrinkable: false },
    { title: "tok (est)", align: "right", shrinkable: false }
  ];
  const rows = report.messages.byPartType.map((part) => [
    { text: part.countedOnly ? `${part.partType} *` : part.partType, tone: "base" },
    { text: String(part.parts), tone: "muted" },
    { text: part.countedOnly && part.estimatedTokens === 0 ? "\u2014" : formatTokens(part.estimatedTokens), tone: "muted" }
  ]);
  return buildTable(specs, rows, layout);
}
function largestMessagesTable(report, layout) {
  if (report.messages.largest.length === 0)
    return buildTable([{ title: "no messages", align: "left" }], [], layout);
  const specs = [
    { title: "#", align: "right", shrinkable: false },
    { title: "role", align: "left" },
    { title: "parts", align: "right", shrinkable: false },
    { title: "tok (est)", align: "right", shrinkable: false },
    ...layout.tier === "wide" ? [{ title: "chars", align: "right", shrinkable: false }] : []
  ];
  const rows = report.messages.largest.map((message) => {
    const cells = [
      { text: String(message.index), tone: "muted" },
      { text: message.role, tone: "base" },
      { text: String(message.parts), tone: "muted" },
      { text: formatTokens(message.estimatedTokens), tone: "base" }
    ];
    if (layout.tier === "wide")
      cells.push({ text: formatTokens(message.characters), tone: "muted" });
    return cells;
  });
  return buildTable(specs, rows, layout);
}
function historyModel(report, layout, lastN) {
  const all = report.history;
  const points = lastN !== undefined ? all.slice(-lastN) : all;
  const totalPoints = all.length;
  const specs = [
    { title: "time", align: "left", shrinkable: false },
    { title: "est total", align: "right", shrinkable: false },
    ...layout.tier === "medium" || layout.tier === "wide" ? [{ title: "delta", align: "right", shrinkable: false }] : [],
    { title: "msgs", align: "right", shrinkable: false },
    ...layout.tier !== "narrow" ? [
      { title: "sys", align: "right", shrinkable: false },
      { title: "msg", align: "right", shrinkable: false },
      { title: "tools", align: "right", shrinkable: false }
    ] : []
  ];
  const rows = points.map((point, index) => {
    const previous = index > 0 ? points[index - 1] : undefined;
    const delta = previous === undefined ? undefined : point.estimatedInputTokens - previous.estimatedInputTokens;
    const deltaText = delta === undefined ? "\u2014" : `${delta >= 0 ? "+" : ""}${formatHuman(delta)}`;
    const cells = [
      { text: `${formatClock(point.capturedAt)}Z`, tone: "muted" },
      { text: formatTokens(point.estimatedInputTokens), tone: "base" }
    ];
    if (layout.tier !== "narrow")
      cells.push({ text: deltaText, tone: delta !== undefined && delta > 0 ? "warning" : "muted" });
    cells.push({ text: String(point.messageCount), tone: "muted" });
    if (layout.tier !== "narrow") {
      cells.push({ text: formatHuman(point.systemTokens), tone: "muted" });
      cells.push({ text: formatHuman(point.messageTokens), tone: "muted" });
      cells.push({ text: formatHuman(point.toolTokens), tone: "muted" });
    }
    return cells;
  });
  return {
    points: points.length,
    totalPoints,
    table: buildTable(specs, rows, layout),
    note: totalPoints <= 1 ? "One snapshot so far \u2014 history grows as the session continues (a snapshot is taken each time the agent loop assembles context)." : `Newest last${lastN !== undefined ? ` \xB7 showing the last ${points.length} of ${totalPoints}` : ""}.`
  };
}
function perModelTable(stats, layout) {
  const narrow = layout.tier === "narrow";
  const specs = [
    { title: "model", align: "left", min: 8, elide: "end" },
    { title: narrow ? "ses" : "sessions", align: "right", shrinkable: false },
    { title: narrow ? "avg" : "avg latest", align: "right", shrinkable: false },
    { title: "peak", align: "right", shrinkable: false }
  ];
  const rows = stats.context.perModel.map((model, index) => [
    { text: `${model.providerID}/${model.id}`, tone: index === 0 ? "accent" : "base" },
    { text: String(model.sessions), tone: "muted" },
    { text: formatHuman(model.avgLatestEstimatedInputTokens), tone: "base" },
    { text: formatHuman(model.peakEstimatedInputTokens), tone: "base" }
  ]);
  return buildTable(specs, rows, layout);
}
function allSessionsToolTables(stats, layout) {
  const schemaSpecs = [
    { title: "tool", align: "left", min: 8, elide: "middle" },
    { title: "sessions", align: "right", shrinkable: false },
    { title: "tok (est)", align: "right", shrinkable: false }
  ];
  const schema = buildTable(schemaSpecs, stats.tools?.schema.map((tool, index) => [
    { text: tool.id, tone: index === 0 ? "accent" : "base" },
    { text: String(tool.sessions), tone: "muted" },
    { text: formatTokens(tool.estimatedTokens), tone: "base" }
  ]) ?? [], layout);
  const ioSpecs = [
    { title: "tool", align: "left", min: 8, elide: "middle" },
    { title: "calls", align: "right", shrinkable: false },
    { title: "results", align: "right", shrinkable: false },
    { title: "tok (est)", align: "right", shrinkable: false }
  ];
  const io = buildTable(ioSpecs, stats.tools?.io.map((entry, index) => [
    { text: entry.name, tone: index === 0 ? "accent" : "base" },
    { text: String(entry.calls), tone: "muted" },
    { text: String(entry.results), tone: "muted" },
    { text: formatTokens(entry.estimatedTokens), tone: "base" }
  ]) ?? [], layout);
  return { schema, io };
}
function allSessionsSessionsTable(stats, layout) {
  const specs = [
    { title: "session", align: "left", min: 8, elide: "middle" },
    { title: "dir", align: "left", elide: "middle" },
    { title: "latest est", align: "right", shrinkable: false },
    ...layout.tier === "narrow" ? [] : [{ title: "peak", align: "right", shrinkable: false }],
    { title: "snaps", align: "right", shrinkable: false }
  ];
  const rows = stats.sessions.map((session) => {
    const directory = session.directory.split("/").filter(Boolean).pop() ?? session.directory;
    const cells = [
      { text: session.sessionID, tone: "base" },
      { text: directory || "?", tone: "muted" },
      { text: formatHuman(session.latestEstimatedInputTokens), tone: "base" }
    ];
    if (layout.tier !== "narrow")
      cells.push({ text: formatHuman(session.peakEstimatedInputTokens), tone: "muted" });
    cells.push({ text: String(session.snapshotCount), tone: "muted" });
    return cells;
  });
  return buildTable(specs, rows, layout);
}
function locationsTable(stats, layout) {
  const specs = [
    { title: "directory", align: "left", min: 8, elide: "middle" },
    { title: "sessions", align: "right", shrinkable: false },
    { title: "snapshots", align: "right", shrinkable: false },
    ...layout.tier === "narrow" ? [] : [{ title: "last active", align: "left", shrinkable: false }]
  ];
  const rows = stats.locations.map((location) => {
    const cells = [
      { text: location.directory || "?", tone: "base" },
      { text: String(location.sessions), tone: "muted" },
      { text: String(location.snapshots), tone: "muted" }
    ];
    if (layout.tier !== "narrow")
      cells.push({ text: `${formatClock(location.lastActiveAt)}Z`, tone: "muted" });
    return cells;
  });
  return buildTable(specs, rows, layout);
}

// src/dashboard/dashboard.ts
var SESSION_TABS = [
  { id: "overview", title: "Overview", bind: "1" },
  { id: "tools", title: "Tools", bind: "2" },
  { id: "history", title: "History", bind: "3" },
  { id: "usage", title: "Usage", bind: "4" },
  { id: "details", title: "Details", bind: "5" }
];
var ALL_SESSIONS_TABS = [
  { id: "overview", title: "Overview", bind: "1" },
  { id: "tools", title: "Tools", bind: "2" },
  { id: "sessions", title: "Sessions", bind: "3" },
  { id: "usage", title: "Usage", bind: "4" },
  { id: "details", title: "Details", bind: "5" }
];
function sessionDialogPlan(options) {
  const mode = options.mode;
  return {
    scope: "session",
    tabs: SESSION_TABS,
    initialTabId: mode === "tools" ? "tools" : "overview",
    lastN: options.lastN
  };
}
function allSessionsDialogPlan() {
  return { scope: "all", tabs: ALL_SESSIONS_TABS, initialTabId: "overview" };
}
function fitMeta(meta, layout) {
  const out = [];
  let used = 0;
  for (const item of meta) {
    const prefix = out.length === 0 ? "" : " \xB7 ";
    if (used + prefix.length + item.length <= layout.contentWidth) {
      out.push(item);
      used += prefix.length + item.length;
    } else {
      const remaining = layout.contentWidth - used - prefix.length;
      if (remaining >= 4)
        out.push(elideEnd(item, remaining));
      break;
    }
  }
  return out;
}
function sessionHeader(report, layout) {
  const idWidth = layout.tier === "narrow" ? 14 : layout.tier === "medium" ? 22 : 30;
  const meta = [
    elideMiddle(report.sessionID, idWidth),
    `${formatClock(report.capturedAt)}Z`,
    `agent ${report.agent}`,
    elideEnd(formatModel(report.model), layout.tier === "narrow" ? 18 : 34)
  ];
  return {
    title: "Context Doctor",
    badge: "\u2248 est",
    badgeTone: "info",
    meta: fitMeta(meta, layout)
  };
}
function allSessionsHeader(stats, layout) {
  const meta = [
    `${stats.totals.sessions} sessions \xB7 ${stats.totals.snapshots} snapshots`,
    `${stats.totals.locations} location${stats.totals.locations === 1 ? "" : "s"}`,
    `generated ${formatClock(stats.generatedAt)}Z`
  ];
  return {
    title: "Context Doctor \xB7 all sessions",
    badge: "captured only",
    badgeTone: "info",
    meta: fitMeta(meta, layout)
  };
}
function compositionBlock(report, layout) {
  const total = report.totals.estimatedInputTokens;
  const narrowLabels = layout.tier === "narrow";
  const entries = [
    { label: narrowLabels ? "sys" : "system", tokens: report.totals.systemTokens, note: `${report.system.parts} parts` },
    { label: narrowLabels ? "msgs" : "messages", tokens: report.totals.messageTokens, note: `${report.messages.total} msgs` },
    { label: narrowLabels ? "tools" : "tool schemas", tokens: report.totals.toolTokens, note: `${report.tools.total} tools` }
  ];
  const labelWidth = Math.max(...entries.map((entry) => entry.label.length));
  const valueWidth = Math.max(6, ...entries.map((entry) => formatHuman(entry.tokens).length));
  const rows = entries.map(({ label, tokens, note }) => {
    const share = ratioOf(tokens, total);
    return {
      label: label.padEnd(labelWidth),
      bar: barCells(share, layout.barWidth),
      value: formatHuman(tokens).padStart(valueWidth),
      percent: formatPercent(share).padStart(6),
      note: layout.tier === "narrow" ? "" : elideEnd(note, 18),
      tone: "accent"
    };
  });
  return { totalTokens: total, totalText: formatTokens(total), rows };
}
function dominantConsumerInsight(report) {
  const total = report.totals.estimatedInputTokens;
  if (total <= 0)
    return;
  const parts = [
    { label: "system prompt", tokens: report.totals.systemTokens },
    { label: "messages", tokens: report.totals.messageTokens },
    { label: "tool schemas", tokens: report.totals.toolTokens }
  ].filter((part) => part.tokens > 0);
  if (parts.length === 0)
    return;
  const top = parts.reduce((a, b) => b.tokens > a.tokens ? b : a);
  const share = ratioOf(top.tokens, total);
  return {
    text: `${top.label} dominate \xB7 ${formatPercent(share)} of est. input (${formatTokens(top.tokens)} of ${formatTokens(total)} tok)`,
    tone: "accent"
  };
}
function topSchemaToolInsight(report) {
  if (report.tools.ranked.length === 0 || report.tools.estimatedTokens <= 0)
    return;
  const top = report.tools.ranked[0];
  const share = ratioOf(top.estimatedTokens, report.tools.estimatedTokens);
  return {
    text: `${top.id} is the largest schema \xB7 ${formatTokens(top.estimatedTokens)} of ${formatTokens(report.tools.estimatedTokens)} tok (${formatPercent(share)})`,
    tone: "accent"
  };
}
function sessionKpis(report) {
  const total = report.totals.estimatedInputTokens;
  const window = report.reported.contextWindowTokens;
  const pct = report.reported.utilizationEstimatedPct;
  return [
    {
      label: "est. input \u2248",
      value: formatHuman(total),
      sub: `${formatTokens(total)} tok`,
      tone: "accent",
      estimate: true
    },
    window !== undefined ? {
      label: "context",
      value: pct !== undefined ? `${pct.toFixed(1)}%` : "n/a",
      sub: `${formatHuman(window)} window`,
      tone: toneForUtilization(pct),
      estimate: true
    } : { label: "context", value: "n/a", sub: "window unknown", tone: "muted" },
    { label: "messages", value: String(report.messages.total), sub: `${report.tools.total} tools`, tone: "base" },
    { label: "model", value: `${report.model.providerID}/${report.model.id}`, sub: `agent ${report.agent}`, tone: "base" }
  ];
}
function allSessionsKpis(stats) {
  return [
    { label: "sessions", value: formatTokens(stats.totals.sessions), sub: `${formatTokens(stats.totals.snapshots)} snapshots`, tone: "base" },
    {
      label: "avg latest \u2248",
      value: formatHuman(stats.context.avgLatestEstimatedInputTokens),
      sub: "est per session",
      tone: "accent",
      estimate: true
    },
    {
      label: "peak \u2248",
      value: formatHuman(stats.context.peakEstimatedInputTokens),
      sub: "est per session",
      tone: "accent",
      estimate: true
    },
    { label: "locations", value: String(stats.totals.locations), sub: `cap ${stats.retention.maxSessionsPerLocation}/loc`, tone: "base" }
  ];
}
function reportedKpis(tokens) {
  return [
    { label: "input", value: formatHuman(tokens.input), sub: `${formatTokens(tokens.input)} tok`, tone: "base" },
    { label: "output", value: formatHuman(tokens.output), sub: `${formatTokens(tokens.output)} tok`, tone: "base" },
    { label: "cache read", value: formatHuman(tokens.cacheRead), sub: `${formatTokens(tokens.cacheRead)} tok`, tone: "base" },
    { label: "cache write", value: formatHuman(tokens.cacheWrite), sub: `${formatTokens(tokens.cacheWrite)} tok`, tone: "base" }
  ];
}
function sessionUsageModel(report, layout) {
  const reported = report.reported;
  const cumulative = reported.cumulative;
  const window = reported.contextWindowTokens;
  const pct = reported.utilizationEstimatedPct;
  const utilization = window !== undefined ? {
    label: "estimated context",
    bar: barCells(pct !== undefined ? pct / 100 : 0, layout.barWidth),
    value: `${formatHuman(report.totals.estimatedInputTokens)} of ${formatHuman(window)} tok`,
    percent: pct !== undefined ? `${pct.toFixed(1)}%` : undefined,
    tone: toneForUtilization(pct)
  } : undefined;
  return {
    available: cumulative !== undefined,
    kpis: cumulative ? reportedKpis(cumulative.tokens) : [],
    kv: cumulative ? [
      { key: "source", value: cumulative.source, tone: "muted" },
      { key: "captured", value: `${formatClock(cumulative.capturedAt)}Z`, tone: "muted" },
      { key: "kind", value: cumulative.ephemeral ? "ephemeral (live event)" : "durable (per-step sum)", tone: "muted" },
      ...reported.lastStep ? [{ key: "last reply", value: `in ${formatTokens(reported.lastStep.tokens.input)} \xB7 out ${formatTokens(reported.lastStep.tokens.output)}`, tone: "muted" }] : [],
      ...reported.durableSteps !== undefined ? [{ key: "durable steps", value: String(reported.durableSteps), tone: "muted" }] : []
    ] : [{ key: "status", value: "no provider-reported usage observed yet", tone: "muted" }],
    auxiliary: (reported.auxiliary ?? []).map((aux) => ({
      key: aux.source,
      value: `in ${formatTokens(aux.tokens.input)} \xB7 out ${formatTokens(aux.tokens.output)} (never summed)`
    })),
    utilization,
    notes: reported.notes
  };
}
function allSessionsUsageModel(stats) {
  const usage = stats.usage;
  if (usage === undefined) {
    return { available: false, kpis: [], kv: [], auxiliary: [], utilization: undefined, notes: stats.notes };
  }
  return {
    available: true,
    kpis: reportedKpis(usage.tokens),
    kv: [
      { key: "sessions with usage", value: String(usage.sessionsWithUsage), tone: "muted" },
      ...usage.capturedThrough !== undefined ? [{ key: "captured through", value: `${formatClock(usage.capturedThrough)}Z`, tone: "muted" }] : [],
      { key: "rule", value: "sum of each session's LATEST cumulative value \u2014 never repeated events", tone: "muted" }
    ],
    auxiliary: [],
    utilization: undefined,
    notes: stats.notes
  };
}
function wrappedBlock(title, lines, layout) {
  return { title, lines: lines.flatMap((line) => wrapProse(line, layout.contentWidth)) };
}
function sessionDetails(report, layout) {
  const width = layout.contentWidth;
  const blocks = [
    {
      title: "Session",
      lines: [
        `id ${elideMiddle(report.sessionID, width - 4)}`,
        `agent ${report.agent} \xB7 model ${formatModel(report.model)}`,
        `captured ${formatTimestamp(report.capturedAt)}`
      ]
    },
    {
      title: "Estimation (heuristic, local)",
      lines: [
        `~${report.estimation.latinCharsPerToken} chars/tok latin \xB7 ~${report.estimation.cjkCharsPerToken} chars/tok CJK \xB7 remote calls: ${report.estimation.remoteCalls ? "yes" : "none"}`,
        report.estimation.note
      ]
    },
    {
      title: "System prompt",
      lines: [
        `${report.system.parts} parts \xB7 ${formatTokens(report.system.characters)} chars \xB7 ${report.system.cacheHintedParts} cache-hinted \xB7 estimated ${formatTokens(report.system.estimatedTokens)} tok`,
        report.system.provenance.note
      ]
    },
    {
      title: "Messages by role",
      lines: tableLines(rolesTable(report, layout))
    },
    {
      title: "Messages by part type (* counted only, not token-estimated)",
      lines: tableLines(partTypesTable(report, layout))
    },
    {
      title: "Largest messages",
      lines: tableLines(largestMessagesTable(report, layout))
    },
    {
      title: "Retention & errors",
      lines: [
        `sessions tracked ${report.retention.sessionsTracked}/${report.retention.maxSessions} \xB7 snapshots ${report.retention.snapshotsForSession}/${report.retention.maxSnapshotsPerSession} (this session) \xB7 hook errors ${report.errors.hookErrorCount}`,
        ...report.errors.lastErrorAt !== undefined ? [
          `last hook error ${formatTimestamp(report.errors.lastErrorAt)}${report.errors.lastErrorCode ? ` \xB7 ${report.errors.lastErrorCode}` : ""}`
        ] : []
      ]
    },
    { title: "Scope", lines: [report.scope.note] },
    { title: "Limits & attribution notes", lines: report.limits.map((limit) => `\xB7 ${limit}`) }
  ];
  return blocks.map((block) => wrappedBlock(block.title, block.lines, layout));
}
function allSessionsDetails(stats, layout) {
  const blocks = [
    { title: "Locations", lines: tableLines(locationsTable(stats, layout)) },
    {
      title: "Retention",
      lines: [
        `sessions ${stats.retention.sessions} \xB7 snapshots ${stats.retention.snapshots} \xB7 cap ${stats.retention.maxSessionsPerLocation} sessions/location \xB7 max age ${Math.round(stats.retention.maxAgeMs / 3600000)}h`
      ]
    },
    {
      title: "Coverage & limits",
      lines: stats.notes.map((note) => `\xB7 ${note}`)
    }
  ];
  return blocks.map((block) => wrappedBlock(block.title, block.lines, layout));
}

// src/dashboard/palette.ts
import { RGBA, rgbToHex } from "@opentui/core";
var HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
function paletteFrom(theme, themeMode) {
  const root = theme;
  const light = themeMode === "light";
  const asColor = (value, fallback) => {
    if (typeof value === "string") {
      const text = value.trim();
      return HEX.test(text) ? text : fallback;
    }
    if (value instanceof RGBA || typeof value === "object" && value !== null && typeof value.toInts === "function") {
      const intent = value.intent;
      if (intent !== undefined && intent !== "rgb")
        return fallback;
      try {
        const hex = rgbToHex(value);
        return HEX.test(hex) ? hex : fallback;
      } catch {
        return fallback;
      }
    }
    return fallback;
  };
  const pick = (group, keys, fallback) => {
    for (const key of keys) {
      const color = asColor(group?.[key], "");
      if (color.length > 0)
        return color;
    }
    return fallback;
  };
  const darkAccent = light ? "#0969da" : "#58a6ff";
  const accent = asColor(root?.markdown?.link, pick(root?.accent, ["base", "fg", "primary"], asColor(root?.hue?.accent?.["500"], darkAccent)));
  const base = pick(root?.text, ["base", "primary", "default"], light ? "#1f2328" : "#e6edf3");
  const muted = pick(root?.text, ["muted", "subtle", "secondary", "base"], light ? "#59636e" : "#8b949e");
  const border = asColor(root?.border?.base, light ? "#d1d9e0" : "#3d444d");
  const feedback = (kind, fallback) => asColor(root?.text?.feedback?.[kind]?.base, fallback);
  return {
    base,
    muted,
    heading: accent,
    accent,
    success: feedback("success", light ? "#1a7f37" : "#3fb950"),
    warning: feedback("warning", light ? "#9a6700" : "#d29922"),
    error: feedback("error", light ? "#cf222e" : "#f85149"),
    info: feedback("info", light ? "#0969da" : "#58a6ff"),
    border,
    barEmpty: border
  };
}
function toneColor(tone, colors) {
  switch (tone) {
    case "muted":
      return colors.muted;
    case "accent":
      return colors.accent;
    case "success":
      return colors.success;
    case "warning":
      return colors.warning;
    case "error":
      return colors.error;
    case "info":
      return colors.info;
    default:
      return colors.base;
  }
}

// src/dashboard/shell.tsx
import { use as _$use } from "@opentui/solid";
import { spread as _$spread } from "@opentui/solid";
import { mergeProps as _$mergeProps } from "@opentui/solid";
import { memo as _$memo } from "@opentui/solid";
import { createComponent as _$createComponent } from "@opentui/solid";
import { effect as _$effect } from "@opentui/solid";
import { createTextNode as _$createTextNode } from "@opentui/solid";
import { insertNode as _$insertNode } from "@opentui/solid";
import { insert as _$insert } from "@opentui/solid";
import { setProp as _$setProp } from "@opentui/solid";
import { createElement as _$createElement } from "@opentui/solid";
import { TextAttributes } from "@opentui/core";
import { useTerminalDimensions } from "@opentui/solid";
import { createMemo, createSignal, For } from "solid-js";

// src/dashboard/commands.ts
var JUMP = 1e6;
function dashboardCommands(nav, scrollBy) {
  const page = () => Math.max(3, nav.pageSize?.() ?? 20);
  const step = (delta) => {
    const index = nav.tabs.findIndex((tab) => tab.id === nav.current());
    if (index === -1 || nav.tabs.length === 0)
      return;
    const next = (index + delta + nav.tabs.length) % nav.tabs.length;
    nav.select(nav.tabs[next].id);
  };
  return [
    { id: "context-doctor.scroll.up", title: "Scroll up", group: "Context Doctor", bind: "up", run: () => scrollBy(-1) },
    { id: "context-doctor.scroll.down", title: "Scroll down", group: "Context Doctor", bind: "down", run: () => scrollBy(1) },
    { id: "context-doctor.scroll.page-up", title: "Page up", group: "Context Doctor", bind: "pageup", run: () => scrollBy(-page()) },
    { id: "context-doctor.scroll.page-down", title: "Page down", group: "Context Doctor", bind: "pagedown", run: () => scrollBy(page()) },
    { id: "context-doctor.scroll.top", title: "Jump to top", group: "Context Doctor", bind: "home", run: () => scrollBy(-JUMP) },
    { id: "context-doctor.scroll.bottom", title: "Jump to bottom", group: "Context Doctor", bind: "end", run: () => scrollBy(JUMP) },
    { id: "context-doctor.scroll.top-vim", title: "Jump to top (vim)", group: "Context Doctor", bind: "g", run: () => scrollBy(-JUMP) },
    { id: "context-doctor.scroll.bottom-vim", title: "Jump to bottom (vim)", group: "Context Doctor", bind: "G", run: () => scrollBy(JUMP) },
    { id: "context-doctor.tab.next", title: "Next tab", group: "Context Doctor", bind: "right", run: () => step(1) },
    { id: "context-doctor.tab.prev", title: "Previous tab", group: "Context Doctor", bind: "left", run: () => step(-1) },
    ...nav.tabs.map((tab, index) => ({
      id: `context-doctor.tab.${tab.id}`,
      title: `Open ${tab.title ?? tab.id} tab`,
      group: "Context Doctor",
      bind: String(index + 1),
      run: () => nav.select(tab.id)
    }))
  ];
}

// src/dashboard/shell.tsx
function spanAttrs(fg, attributes) {
  return {
    fg,
    attributes
  };
}
function HeaderView(props) {
  return (() => {
    var _el$ = _$createElement("box"), _el$2 = _$createElement("box"), _el$3 = _$createElement("text"), _el$4 = _$createElement("text"), _el$5 = _$createTextNode(`[`), _el$6 = _$createTextNode(`]`), _el$7 = _$createElement("text");
    _$insertNode(_el$, _el$2);
    _$insertNode(_el$, _el$7);
    _$setProp(_el$, "flexDirection", "column");
    _$insertNode(_el$2, _el$3);
    _$insertNode(_el$2, _el$4);
    _$setProp(_el$2, "flexDirection", "row");
    _$setProp(_el$2, "gap", 1);
    _$insert(_el$3, () => props.title);
    _$insertNode(_el$4, _el$5);
    _$insertNode(_el$4, _el$6);
    _$insert(_el$4, () => props.badge, _el$6);
    _$insert(_el$7, () => props.meta.join(" \xB7 "));
    _$effect((_p$) => {
      var _v$ = props.colors.heading, _v$2 = TextAttributes.BOLD, _v$3 = toneColor(props.badgeTone, props.colors), _v$4 = props.colors.muted;
      _v$ !== _p$.e && (_p$.e = _$setProp(_el$3, "fg", _v$, _p$.e));
      _v$2 !== _p$.t && (_p$.t = _$setProp(_el$3, "attributes", _v$2, _p$.t));
      _v$3 !== _p$.a && (_p$.a = _$setProp(_el$4, "fg", _v$3, _p$.a));
      _v$4 !== _p$.o && (_p$.o = _$setProp(_el$7, "fg", _v$4, _p$.o));
      return _p$;
    }, {
      e: undefined,
      t: undefined,
      a: undefined,
      o: undefined
    });
    return _el$;
  })();
}
function TabBar(props) {
  return (() => {
    var _el$8 = _$createElement("box");
    _$setProp(_el$8, "flexDirection", "column");
    _$setProp(_el$8, "paddingTop", 1);
    _$setProp(_el$8, "paddingBottom", 1);
    _$insert(_el$8, _$createComponent(For, {
      get each() {
        return tabBarRows(props.tabs, props.active(), props.layout);
      },
      children: (row) => (() => {
        var _el$9 = _$createElement("box");
        _$setProp(_el$9, "flexDirection", "row");
        _$setProp(_el$9, "gap", 2);
        _$insert(_el$9, _$createComponent(For, {
          each: row,
          children: (tab) => (() => {
            var _el$0 = _$createElement("text");
            _$insert(_el$0, (() => {
              var _c$ = _$memo(() => !!(tab.active && tab.marker));
              return () => _c$() ? `\u258C${tab.text}` : _$memo(() => !!tab.marker)() ? ` ${tab.text}` : tab.text;
            })());
            _$effect((_p$) => {
              var _v$5 = tab.active ? props.colors.accent : props.colors.muted, _v$6 = tab.active ? TextAttributes.BOLD : undefined;
              _v$5 !== _p$.e && (_p$.e = _$setProp(_el$0, "fg", _v$5, _p$.e));
              _v$6 !== _p$.t && (_p$.t = _$setProp(_el$0, "attributes", _v$6, _p$.t));
              return _p$;
            }, {
              e: undefined,
              t: undefined
            });
            return _el$0;
          })()
        }));
        return _el$9;
      })()
    }));
    return _el$8;
  })();
}
function KpiView(props) {
  return _$createComponent(For, {
    get each() {
      return props.grid.rows;
    },
    children: (row) => (() => {
      var _el$1 = _$createElement("box");
      _$setProp(_el$1, "flexDirection", "row");
      _$setProp(_el$1, "gap", 2);
      _$setProp(_el$1, "paddingBottom", 1);
      _$insert(_el$1, _$createComponent(For, {
        each: row,
        children: (kpi) => (() => {
          var _el$10 = _$createElement("box"), _el$11 = _$createElement("text"), _el$12 = _$createElement("text");
          _$insertNode(_el$10, _el$11);
          _$insertNode(_el$10, _el$12);
          _$setProp(_el$10, "flexDirection", "column");
          _$setProp(_el$10, "border", ["left"]);
          _$setProp(_el$10, "paddingLeft", 1);
          _$insert(_el$11, () => kpi.label);
          _$insert(_el$12, () => kpi.value);
          _$insert(_el$10, (() => {
            var _c$2 = _$memo(() => kpi.sub === undefined);
            return () => _c$2() ? null : (() => {
              var _el$13 = _$createElement("text");
              _$insert(_el$13, () => kpi.sub);
              _$effect((_$p) => _$setProp(_el$13, "fg", props.colors.muted, _$p));
              return _el$13;
            })();
          })(), null);
          _$effect((_p$) => {
            var _v$7 = props.grid.cellWidth, _v$8 = toneColor(kpi.tone, props.colors), _v$9 = props.colors.muted, _v$0 = toneColor(kpi.tone, props.colors), _v$1 = TextAttributes.BOLD;
            _v$7 !== _p$.e && (_p$.e = _$setProp(_el$10, "width", _v$7, _p$.e));
            _v$8 !== _p$.t && (_p$.t = _$setProp(_el$10, "borderColor", _v$8, _p$.t));
            _v$9 !== _p$.a && (_p$.a = _$setProp(_el$11, "fg", _v$9, _p$.a));
            _v$0 !== _p$.o && (_p$.o = _$setProp(_el$12, "fg", _v$0, _p$.o));
            _v$1 !== _p$.i && (_p$.i = _$setProp(_el$12, "attributes", _v$1, _p$.i));
            return _p$;
          }, {
            e: undefined,
            t: undefined,
            a: undefined,
            o: undefined,
            i: undefined
          });
          return _el$10;
        })()
      }));
      return _el$1;
    })()
  });
}
function BarRows(props) {
  return _$createComponent(For, {
    get each() {
      return props.rows;
    },
    children: (row) => (() => {
      var _el$14 = _$createElement("text"), _el$15 = _$createElement("span"), _el$16 = _$createElement("span"), _el$17 = _$createElement("span"), _el$18 = _$createElement("span"), _el$19 = _$createElement("span");
      _$insertNode(_el$14, _el$15);
      _$insertNode(_el$14, _el$16);
      _$insertNode(_el$14, _el$17);
      _$insertNode(_el$14, _el$18);
      _$insertNode(_el$14, _el$19);
      _$spread(_el$15, _$mergeProps(() => spanAttrs(props.colors.muted, undefined)), true);
      _$insert(_el$15, () => `${row.label}  `);
      _$spread(_el$16, _$mergeProps(() => spanAttrs(toneColor(row.tone, props.colors), undefined)), true);
      _$insert(_el$16, () => "\u2588".repeat(row.bar.filled));
      _$spread(_el$17, _$mergeProps(() => spanAttrs(props.colors.barEmpty, undefined)), true);
      _$insert(_el$17, () => "\u2591".repeat(row.bar.empty));
      _$spread(_el$18, _$mergeProps(() => spanAttrs(props.colors.base, undefined)), true);
      _$insert(_el$18, () => ` ${row.value} `);
      _$spread(_el$19, _$mergeProps(() => spanAttrs(toneColor(row.tone, props.colors), undefined)), true);
      _$insert(_el$19, () => row.percent);
      _$insert(_el$14, (() => {
        var _c$3 = _$memo(() => row.note === "");
        return () => _c$3() ? null : (() => {
          var _el$20 = _$createElement("span");
          _$spread(_el$20, _$mergeProps(() => spanAttrs(props.colors.muted, undefined)), true);
          _$insert(_el$20, () => `  ${row.note}`);
          return _el$20;
        })();
      })(), null);
      return _el$14;
    })()
  });
}
function TableView(props) {
  return (() => {
    var _el$21 = _$createElement("box"), _el$22 = _$createElement("text");
    _$insertNode(_el$21, _el$22);
    _$setProp(_el$21, "flexDirection", "column");
    _$insert(_el$22, () => props.model.header.join(TABLE_GAP_TEXT).trimEnd());
    _$insert(_el$21, _$createComponent(For, {
      get each() {
        return props.model.rows;
      },
      children: (row) => (() => {
        var _el$23 = _$createElement("text");
        _$insert(_el$23, _$createComponent(For, {
          get each() {
            return row.cells;
          },
          children: (cell, index) => (() => {
            var _el$24 = _$createElement("span");
            _$spread(_el$24, _$mergeProps(() => spanAttrs(toneColor(cell.tone, props.colors), cell.bold ? TextAttributes.BOLD : undefined)), true);
            _$insert(_el$24, (() => {
              var _c$4 = _$memo(() => index() === 0);
              return () => _c$4() ? cell.padded : `${TABLE_GAP_TEXT}${cell.padded}`;
            })());
            return _el$24;
          })()
        }));
        return _el$23;
      })()
    }), null);
    _$effect((_p$) => {
      var _v$10 = props.colors.muted, _v$11 = TextAttributes.BOLD;
      _v$10 !== _p$.e && (_p$.e = _$setProp(_el$22, "fg", _v$10, _p$.e));
      _v$11 !== _p$.t && (_p$.t = _$setProp(_el$22, "attributes", _v$11, _p$.t));
      return _p$;
    }, {
      e: undefined,
      t: undefined
    });
    return _el$21;
  })();
}
function SectionTitle(props) {
  return (() => {
    var _el$25 = _$createElement("text");
    _$setProp(_el$25, "paddingTop", 1);
    _$insert(_el$25, () => props.title);
    _$effect((_p$) => {
      var _v$12 = props.colors.heading, _v$13 = TextAttributes.BOLD;
      _v$12 !== _p$.e && (_p$.e = _$setProp(_el$25, "fg", _v$12, _p$.e));
      _v$13 !== _p$.t && (_p$.t = _$setProp(_el$25, "attributes", _v$13, _p$.t));
      return _p$;
    }, {
      e: undefined,
      t: undefined
    });
    return _el$25;
  })();
}
function InsightLine(props) {
  return (() => {
    var _el$26 = _$createElement("text");
    _$insert(_el$26, () => `\u25B8 ${props.text}`);
    _$effect((_$p) => _$setProp(_el$26, "fg", toneColor(props.tone, props.colors), _$p));
    return _el$26;
  })();
}
function NoteLines(props) {
  return _$createComponent(For, {
    get each() {
      return props.lines;
    },
    children: (line) => (() => {
      var _el$27 = _$createElement("text");
      _$setProp(_el$27, "wrapMode", "word");
      _$insert(_el$27, line);
      _$effect((_$p) => _$setProp(_el$27, "fg", props.colors.muted, _$p));
      return _el$27;
    })()
  });
}
function KeyValueRows(props) {
  const keyWidth = props.rows.reduce((max, row) => Math.max(max, row.key.length), 0);
  return _$createComponent(For, {
    get each() {
      return props.rows;
    },
    children: (row) => (() => {
      var _el$28 = _$createElement("text"), _el$29 = _$createElement("span"), _el$30 = _$createElement("span");
      _$insertNode(_el$28, _el$29);
      _$insertNode(_el$28, _el$30);
      _$spread(_el$29, _$mergeProps(() => spanAttrs(props.colors.muted, undefined)), true);
      _$insert(_el$29, () => `${row.key.padEnd(keyWidth)}  `);
      _$spread(_el$30, _$mergeProps(() => spanAttrs(toneColor(row.tone ?? "base", props.colors), undefined)), true);
      _$insert(_el$30, () => row.value);
      return _el$28;
    })()
  });
}
function ProseBlocks(props) {
  return _$createComponent(For, {
    get each() {
      return props.blocks;
    },
    children: (block) => (() => {
      var _el$31 = _$createElement("box");
      _$setProp(_el$31, "flexDirection", "column");
      _$setProp(_el$31, "paddingBottom", 1);
      _$insert(_el$31, _$createComponent(SectionTitle, {
        get title() {
          return block.title;
        },
        get colors() {
          return props.colors;
        }
      }), null);
      _$insert(_el$31, _$createComponent(For, {
        get each() {
          return block.lines;
        },
        children: (line) => (() => {
          var _el$32 = _$createElement("text");
          _$setProp(_el$32, "wrapMode", "word");
          _$insert(_el$32, line);
          _$effect((_$p) => _$setProp(_el$32, "fg", props.colors.base, _$p));
          return _el$32;
        })()
      }), null);
      return _el$31;
    })()
  });
}
function DashboardShell(props) {
  const dimensions = useTerminalDimensions();
  const [active, setActive] = createSignal(props.initialTabId);
  const maxHeight = createMemo(() => Math.max(6, dimensions().height - 12));
  let scroll;
  const scrollBy = (delta) => {
    if (scroll && !scroll.isDestroyed)
      scroll.scrollBy(delta);
  };
  const select = (id) => {
    if (!props.tabs.some((tab) => tab.id === id))
      return;
    setActive(id);
    if (scroll && !scroll.isDestroyed)
      scroll.scrollTop = 0;
  };
  props.layer(() => ({
    mode: "modal",
    commands: dashboardCommands({
      tabs: props.tabs,
      current: active,
      select,
      pageSize: () => Math.max(3, Math.floor(maxHeight() * 0.6))
    }, scrollBy)
  }));
  return (() => {
    var _el$33 = _$createElement("box"), _el$34 = _$createElement("scrollbox"), _el$35 = _$createElement("text");
    _$insertNode(_el$33, _el$34);
    _$insertNode(_el$33, _el$35);
    _$setProp(_el$33, "flexDirection", "column");
    _$setProp(_el$33, "paddingBottom", 1);
    _$setProp(_el$33, "paddingLeft", 2);
    _$setProp(_el$33, "paddingRight", 2);
    _$insert(_el$33, () => props.header(props.colors, props.layout()), _el$34);
    _$insert(_el$33, _$createComponent(TabBar, {
      get tabs() {
        return props.tabs;
      },
      active,
      get colors() {
        return props.colors;
      },
      get layout() {
        return props.layout();
      }
    }), _el$34);
    _$use((node) => {
      scroll = node;
    }, _el$34);
    _$setProp(_el$34, "paddingLeft", 1);
    _$setProp(_el$34, "paddingRight", 1);
    _$setProp(_el$34, "scrollX", false);
    _$insert(_el$34, () => props.body(active(), props.colors, props.layout()));
    _$insert(_el$35, () => footerHint(props.layout()));
    _$effect((_p$) => {
      var _v$14 = maxHeight(), _v$15 = props.colors.muted;
      _v$14 !== _p$.e && (_p$.e = _$setProp(_el$34, "maxHeight", _v$14, _p$.e));
      _v$15 !== _p$.t && (_p$.t = _$setProp(_el$35, "fg", _v$15, _p$.t));
      return _p$;
    }, {
      e: undefined,
      t: undefined
    });
    return _el$33;
  })();
}

// src/dashboard/all-sessions-dashboard.tsx
function AllOverviewTab(props) {
  const stats = props.stats;
  return (() => {
    var _el$ = _$createElement2("box");
    _$setProp2(_el$, "flexDirection", "column");
    _$insert2(_el$, _$createComponent2(KpiView, {
      get grid() {
        return kpiGrid(allSessionsKpis(stats), props.layout);
      },
      get colors() {
        return props.colors;
      }
    }), null);
    _$insert2(_el$, _$createComponent2(SectionTitle, {
      title: "Estimated context by model (per-session latest snapshot)",
      get colors() {
        return props.colors;
      }
    }), null);
    _$insert2(_el$, _$createComponent2(TableView, {
      get model() {
        return perModelTable(stats, props.layout);
      },
      get colors() {
        return props.colors;
      }
    }), null);
    _$insert2(_el$, _$createComponent2(NoteLines, {
      lines: ["Per-session snapshot estimates only: repeated snapshots of one session are never summed as consumption. Reported usage lives on the Usage tab."],
      get colors() {
        return props.colors;
      }
    }), null);
    return _el$;
  })();
}
function AllToolsTab(props) {
  const tables = allSessionsToolTables(props.stats, props.layout);
  return (() => {
    var _el$2 = _$createElement2("box");
    _$setProp2(_el$2, "flexDirection", "column");
    _$insert2(_el$2, _$createComponent2(SectionTitle, {
      title: "Tool schema footprint (each session's latest context only)",
      get colors() {
        return props.colors;
      }
    }), null);
    _$insert2(_el$2, _$createComponent2(TableView, {
      get model() {
        return tables.schema;
      },
      get colors() {
        return props.colors;
      }
    }), null);
    _$insert2(_el$2, _$createComponent2(SectionTitle, {
      title: "Tool transcript I/O (each session's latest context only)",
      get colors() {
        return props.colors;
      }
    }), null);
    _$insert2(_el$2, _$createComponent2(TableView, {
      get model() {
        return tables.io;
      },
      get colors() {
        return props.colors;
      }
    }), null);
    _$insert2(_el$2, _$createComponent2(NoteLines, {
      lines: ["Totals aggregate each session's latest retained snapshot; repeated snapshots of the same session are never summed."],
      get colors() {
        return props.colors;
      }
    }), null);
    return _el$2;
  })();
}
function AllSessionsTab(props) {
  return (() => {
    var _el$3 = _$createElement2("box");
    _$setProp2(_el$3, "flexDirection", "column");
    _$insert2(_el$3, _$createComponent2(SectionTitle, {
      get title() {
        return `Newest sessions (top ${props.stats.sessions.length})`;
      },
      get colors() {
        return props.colors;
      }
    }), null);
    _$insert2(_el$3, _$createComponent2(TableView, {
      get model() {
        return allSessionsSessionsTable(props.stats, props.layout);
      },
      get colors() {
        return props.colors;
      }
    }), null);
    return _el$3;
  })();
}
function AllUsageTab(props) {
  const usage = allSessionsUsageModel(props.stats);
  return (() => {
    var _el$4 = _$createElement2("box");
    _$setProp2(_el$4, "flexDirection", "column");
    _$insert2(_el$4, _$createComponent2(SectionTitle, {
      title: "Provider-reported usage totals (not estimates)",
      get colors() {
        return props.colors;
      }
    }), null);
    _$insert2(_el$4, (() => {
      var _c$ = _$memo2(() => !!usage.available);
      return () => _c$() ? _$createComponent2(KpiView, {
        get grid() {
          return kpiGrid(usage.kpis, props.layout);
        },
        get colors() {
          return props.colors;
        }
      }) : _$createComponent2(NoteLines, {
        lines: ["No sessions observed with provider-reported usage yet."],
        get colors() {
          return props.colors;
        }
      });
    })(), null);
    _$insert2(_el$4, _$createComponent2(KeyValueRows, {
      get rows() {
        return usage.kv;
      },
      get colors() {
        return props.colors;
      }
    }), null);
    return _el$4;
  })();
}
function AllDetailsTab(props) {
  return _$createComponent2(ProseBlocks, {
    get blocks() {
      return allSessionsDetails(props.stats, props.layout);
    },
    get colors() {
      return props.colors;
    }
  });
}
function allSessionsTabBody(tabId, stats, colors, layout) {
  switch (tabId) {
    case "tools":
      return _$createComponent2(AllToolsTab, {
        stats,
        colors,
        layout
      });
    case "sessions":
      return _$createComponent2(AllSessionsTab, {
        stats,
        colors,
        layout
      });
    case "usage":
      return _$createComponent2(AllUsageTab, {
        stats,
        colors,
        layout
      });
    case "details":
      return _$createComponent2(AllDetailsTab, {
        stats,
        colors,
        layout
      });
    default:
      return _$createComponent2(AllOverviewTab, {
        stats,
        colors,
        layout
      });
  }
}
function AllSessionsDashboard(props) {
  const colors = paletteFrom(props.theme, props.themeMode);
  const dimensions = useTerminalDimensions2();
  const layout = createMemo2(() => layoutFor(dimensions().width));
  const plan = allSessionsDialogPlan();
  if (!props.stats.available) {
    return (() => {
      var _el$5 = _$createElement2("box"), _el$6 = _$createElement2("text"), _el$8 = _$createElement2("text"), _el$9 = _$createTextNode2(`Unavailable: `), _el$0 = _$createElement2("text"), _el$10 = _$createElement2("text");
      _$insertNode2(_el$5, _el$6);
      _$insertNode2(_el$5, _el$8);
      _$insertNode2(_el$5, _el$0);
      _$insertNode2(_el$5, _el$10);
      _$setProp2(_el$5, "flexDirection", "column");
      _$setProp2(_el$5, "paddingLeft", 2);
      _$setProp2(_el$5, "paddingRight", 2);
      _$setProp2(_el$5, "paddingBottom", 1);
      _$insertNode2(_el$6, _$createTextNode2(`Context Doctor \xB7 all sessions`));
      _$insertNode2(_el$8, _el$9);
      _$insert2(_el$8, () => props.stats.reason ?? "unknown", null);
      _$insertNode2(_el$0, _$createTextNode2(`Per-session reports continue to work from memory; disk persistence is not active.`));
      _$setProp2(_el$0, "wrapMode", "word");
      _$insertNode2(_el$10, _$createTextNode2(`esc close`));
      _$effect2((_p$) => {
        var _v$ = colors.heading, _v$2 = TextAttributes2.BOLD, { error: _v$3, muted: _v$4, muted: _v$5 } = colors;
        _v$ !== _p$.e && (_p$.e = _$setProp2(_el$6, "fg", _v$, _p$.e));
        _v$2 !== _p$.t && (_p$.t = _$setProp2(_el$6, "attributes", _v$2, _p$.t));
        _v$3 !== _p$.a && (_p$.a = _$setProp2(_el$8, "fg", _v$3, _p$.a));
        _v$4 !== _p$.o && (_p$.o = _$setProp2(_el$0, "fg", _v$4, _p$.o));
        _v$5 !== _p$.i && (_p$.i = _$setProp2(_el$10, "fg", _v$5, _p$.i));
        return _p$;
      }, {
        e: undefined,
        t: undefined,
        a: undefined,
        o: undefined,
        i: undefined
      });
      return _el$5;
    })();
  }
  return _$createComponent2(DashboardShell, {
    get tabs() {
      return plan.tabs;
    },
    get initialTabId() {
      return plan.initialTabId;
    },
    colors,
    layout,
    get layer() {
      return props.layer;
    },
    header: (c, l) => {
      const model = allSessionsHeader(props.stats, l);
      return _$createComponent2(HeaderView, {
        colors: c,
        get title() {
          return model.title;
        },
        get badge() {
          return model.badge;
        },
        get badgeTone() {
          return model.badgeTone;
        },
        get meta() {
          return model.meta;
        }
      });
    },
    body: (tabId, c, l) => allSessionsTabBody(tabId, props.stats, c, l)
  });
}

// src/dashboard/args.ts
function parseReportArgs(input) {
  const options = {};
  if (typeof input !== "string")
    return options;
  for (const token of input.trim().split(/\s+/)) {
    if (token === "")
      continue;
    if (token === "short" || token === "detailed" || token === "tools")
      options.mode = token;
    else if (token === "all" || token === "stats")
      options.stats = true;
    else if (/^\d+$/.test(token)) {
      const value = Number.parseInt(token, 10);
      if (Number.isFinite(value) && value >= 1)
        options.lastN = Math.min(200, value);
    }
  }
  return options;
}

// src/dashboard/flow.ts
async function runContextDoctor(deps, args) {
  const options = parseReportArgs(args);
  if (options.stats) {
    let stats;
    try {
      stats = await deps.rpc.stats();
    } catch (error) {
      deps.toast({ message: `Context Doctor: could not load all-sessions stats - ${errorMessage(error)}`, variant: "error" });
      return;
    }
    deps.renderStats(stats);
    return;
  }
  let sessionID = deps.currentSessionID();
  if (!sessionID) {
    let list;
    try {
      list = await deps.rpc.list();
    } catch (error) {
      deps.toast({ message: `Context Doctor: could not list sessions - ${errorMessage(error)}`, variant: "error" });
      return;
    }
    if (list.sessions.length === 0) {
      await deps.dialog.alert({
        title: "Context Doctor",
        message: "No tracked sessions at this location yet. Send a prompt first: snapshots are recorded when the agent loop assembles context."
      });
      return;
    }
    sessionID = await deps.dialog.select({
      title: "Context Doctor: choose a session",
      options: list.sessions.slice(0, 30).map((summary) => ({
        title: summary.sessionID,
        description: `${summary.agent} \xB7 ${summary.lastMessageCount} msgs \xB7 ${summary.snapshotCount} snapshots`,
        value: summary.sessionID
      }))
    });
    if (!sessionID)
      return;
  }
  let report;
  try {
    report = await deps.rpc.report(sessionID);
  } catch (error) {
    const type = error?.type;
    const message = errorMessage(error);
    if (type === "unknown_session") {
      await deps.dialog.alert({
        title: "Context Doctor",
        message: `No context snapshot for this session yet. ${message}`
      });
      return;
    }
    deps.toast({ message: `Context Doctor: ${message}`, variant: "error" });
    return;
  }
  deps.renderReport(report, parseReportArgs(args));
}
function errorMessage(error) {
  if (error instanceof Error)
    return error.message;
  if (typeof error === "object" && error !== null) {
    const message = error.message;
    if (typeof message === "string" && message.length > 0)
      return message;
  }
  return String(error);
}

// src/dashboard/session-dashboard.tsx
import { memo as _$memo3 } from "@opentui/solid";
import { effect as _$effect3 } from "@opentui/solid";
import { insert as _$insert3 } from "@opentui/solid";
import { createTextNode as _$createTextNode3 } from "@opentui/solid";
import { insertNode as _$insertNode3 } from "@opentui/solid";
import { spread as _$spread2 } from "@opentui/solid";
import { mergeProps as _$mergeProps2 } from "@opentui/solid";
import { createComponent as _$createComponent3 } from "@opentui/solid";
import { setProp as _$setProp3 } from "@opentui/solid";
import { createElement as _$createElement3 } from "@opentui/solid";
import { useTerminalDimensions as useTerminalDimensions3 } from "@opentui/solid";
import { createMemo as createMemo3 } from "solid-js";
function SessionOverviewTab(props) {
  const report = props.report;
  const composition = compositionBlock(report, props.layout);
  const insight = dominantConsumerInsight(report);
  return (() => {
    var _el$ = _$createElement3("box"), _el$2 = _$createElement3("text"), _el$3 = _$createElement3("span");
    _$insertNode3(_el$, _el$2);
    _$setProp3(_el$, "flexDirection", "column");
    _$insert3(_el$, _$createComponent3(KpiView, {
      get grid() {
        return kpiGrid(sessionKpis(report), props.layout);
      },
      get colors() {
        return props.colors;
      }
    }), _el$2);
    _$insert3(_el$, _$createComponent3(SectionTitle, {
      title: "Estimated input by section",
      get colors() {
        return props.colors;
      }
    }), _el$2);
    _$insertNode3(_el$2, _el$3);
    _$insertNode3(_el$3, _$createTextNode3(`\u2248`));
    _$spread2(_el$3, _$mergeProps2(() => spanAttrs(props.colors.info, undefined)), true);
    _$insert3(_el$2, () => ` ${composition.totalText} tok total (heuristic estimate \xB7 exact numbers below)`, null);
    _$insert3(_el$, _$createComponent3(BarRows, {
      get rows() {
        return composition.rows;
      },
      get colors() {
        return props.colors;
      }
    }), null);
    _$insert3(_el$, insight === undefined ? null : _$createComponent3(InsightLine, {
      get text() {
        return insight.text;
      },
      get tone() {
        return insight.tone;
      },
      get colors() {
        return props.colors;
      }
    }), null);
    _$insert3(_el$, _$createComponent3(SectionTitle, {
      title: "Message categories (est, % of messages)",
      get colors() {
        return props.colors;
      }
    }), null);
    _$insert3(_el$, _$createComponent3(TableView, {
      get model() {
        return categoriesTable(report, props.layout);
      },
      get colors() {
        return props.colors;
      }
    }), null);
    _$insert3(_el$, _$createComponent3(NoteLines, {
      lines: ["Estimates are local heuristics, not tokenizer output; provider counts are on the Usage tab, attribution notes on Details."],
      get colors() {
        return props.colors;
      }
    }), null);
    _$effect3((_$p) => _$setProp3(_el$2, "fg", props.colors.base, _$p));
    return _el$;
  })();
}
function SessionToolsTab(props) {
  const report = props.report;
  const insight = topSchemaToolInsight(report);
  const groups = toolGroupsBlock(report, props.layout);
  return (() => {
    var _el$5 = _$createElement3("box");
    _$setProp3(_el$5, "flexDirection", "column");
    _$insert3(_el$5, insight === undefined ? null : _$createComponent3(InsightLine, {
      get text() {
        return insight.text;
      },
      get tone() {
        return insight.tone;
      },
      get colors() {
        return props.colors;
      }
    }), null);
    _$insert3(_el$5, _$createComponent3(SectionTitle, {
      get title() {
        return `Tool schemas in the request (${report.tools.total} tools \xB7 top ${report.tools.ranked.length} shown)`;
      },
      get colors() {
        return props.colors;
      }
    }), null);
    _$insert3(_el$5, _$createComponent3(TableView, {
      get model() {
        return toolSchemaTable(report, props.layout);
      },
      get colors() {
        return props.colors;
      }
    }), null);
    _$insert3(_el$5, (() => {
      var _c$ = _$memo3(() => groups.length > 0);
      return () => _c$() ? (() => {
        var _el$6 = _$createElement3("box");
        _$setProp3(_el$6, "flexDirection", "column");
        _$insert3(_el$6, _$createComponent3(SectionTitle, {
          title: "Groups (heuristic attribution)",
          get colors() {
            return props.colors;
          }
        }), null);
        _$insert3(_el$6, _$createComponent3(BarRows, {
          rows: groups,
          get colors() {
            return props.colors;
          }
        }), null);
        return _el$6;
      })() : null;
    })(), null);
    _$insert3(_el$5, _$createComponent3(SectionTitle, {
      title: "Tool I/O in transcript (est \xB7 subset of messages, not additive)",
      get colors() {
        return props.colors;
      }
    }), null);
    _$insert3(_el$5, _$createComponent3(TableView, {
      get model() {
        return toolIOTable(report, props.layout);
      },
      get colors() {
        return props.colors;
      }
    }), null);
    _$insert3(_el$5, _$createComponent3(NoteLines, {
      get lines() {
        return [`Schema figures come from the direct per-request tool definitions, not the full registered catalog (${report.tools.total} tools in this snapshot).`, "Transcript I/O is already counted inside the messages total \u2014 never add it on top."];
      },
      get colors() {
        return props.colors;
      }
    }), null);
    return _el$5;
  })();
}
function SessionHistoryTab(props) {
  const history = historyModel(props.report, props.layout, props.lastN);
  return (() => {
    var _el$7 = _$createElement3("box");
    _$setProp3(_el$7, "flexDirection", "column");
    _$insert3(_el$7, _$createComponent3(SectionTitle, {
      get title() {
        return `Snapshot history (${history.points} shown of ${history.totalPoints})`;
      },
      get colors() {
        return props.colors;
      }
    }), null);
    _$insert3(_el$7, _$createComponent3(NoteLines, {
      get lines() {
        return [history.note];
      },
      get colors() {
        return props.colors;
      }
    }), null);
    _$insert3(_el$7, _$createComponent3(TableView, {
      get model() {
        return history.table;
      },
      get colors() {
        return props.colors;
      }
    }), null);
    return _el$7;
  })();
}
function SessionUsageTab(props) {
  const usage = sessionUsageModel(props.report, props.layout);
  return (() => {
    var _el$8 = _$createElement3("box");
    _$setProp3(_el$8, "flexDirection", "column");
    _$insert3(_el$8, _$createComponent3(SectionTitle, {
      title: "Provider-reported usage (actual counts, not estimates)",
      get colors() {
        return props.colors;
      }
    }), null);
    _$insert3(_el$8, (() => {
      var _c$2 = _$memo3(() => !!usage.available);
      return () => _c$2() ? _$createComponent3(KpiView, {
        get grid() {
          return kpiGrid(usage.kpis, props.layout);
        },
        get colors() {
          return props.colors;
        }
      }) : null;
    })(), null);
    _$insert3(_el$8, _$createComponent3(KeyValueRows, {
      get rows() {
        return usage.kv;
      },
      get colors() {
        return props.colors;
      }
    }), null);
    _$insert3(_el$8, (() => {
      var _c$3 = _$memo3(() => usage.auxiliary.length > 0);
      return () => _c$3() ? (() => {
        var _el$9 = _$createElement3("box");
        _$setProp3(_el$9, "flexDirection", "column");
        _$insert3(_el$9, _$createComponent3(SectionTitle, {
          title: "Auxiliary requests (never summed)",
          get colors() {
            return props.colors;
          }
        }), null);
        _$insert3(_el$9, _$createComponent3(KeyValueRows, {
          get rows() {
            return usage.auxiliary;
          },
          get colors() {
            return props.colors;
          }
        }), null);
        return _el$9;
      })() : null;
    })(), null);
    _$insert3(_el$8, (() => {
      var _c$4 = _$memo3(() => usage.utilization !== undefined);
      return () => _c$4() ? (() => {
        var _el$0 = _$createElement3("box"), _el$1 = _$createElement3("text"), _el$10 = _$createElement3("span"), _el$11 = _$createElement3("span"), _el$12 = _$createElement3("span"), _el$13 = _$createElement3("span");
        _$insertNode3(_el$0, _el$1);
        _$setProp3(_el$0, "flexDirection", "column");
        _$insert3(_el$0, _$createComponent3(SectionTitle, {
          title: "Context window (estimate over registry limit)",
          get colors() {
            return props.colors;
          }
        }), _el$1);
        _$insertNode3(_el$1, _el$10);
        _$insertNode3(_el$1, _el$11);
        _$insertNode3(_el$1, _el$12);
        _$insertNode3(_el$1, _el$13);
        _$spread2(_el$10, _$mergeProps2(() => spanAttrs(props.colors.muted, undefined)), true);
        _$insert3(_el$10, () => `${usage.utilization.label}  `);
        _$spread2(_el$11, _$mergeProps2(() => spanAttrs(toneColor(usage.utilization.tone, props.colors), undefined)), true);
        _$insert3(_el$11, () => "\u2588".repeat(usage.utilization.bar.filled));
        _$spread2(_el$12, _$mergeProps2(() => spanAttrs(props.colors.barEmpty, undefined)), true);
        _$insert3(_el$12, () => "\u2591".repeat(usage.utilization.bar.empty));
        _$spread2(_el$13, _$mergeProps2(() => spanAttrs(props.colors.base, undefined)), true);
        _$insert3(_el$13, () => ` ${usage.utilization.value}`);
        _$insert3(_el$1, (() => {
          var _c$5 = _$memo3(() => usage.utilization.percent === undefined);
          return () => _c$5() ? null : (() => {
            var _el$14 = _$createElement3("span");
            _$spread2(_el$14, _$mergeProps2(() => spanAttrs(toneColor(usage.utilization.tone, props.colors), undefined)), true);
            _$insert3(_el$14, () => ` ${usage.utilization.percent}`);
            return _el$14;
          })();
        })(), null);
        return _el$0;
      })() : _$createComponent3(NoteLines, {
        lines: ["Context-window limit unavailable from the model registry; utilization not computed."],
        get colors() {
          return props.colors;
        }
      });
    })(), null);
    _$insert3(_el$8, _$createComponent3(SectionTitle, {
      title: "Notes",
      get colors() {
        return props.colors;
      }
    }), null);
    _$insert3(_el$8, _$createComponent3(NoteLines, {
      get lines() {
        return usage.notes;
      },
      get colors() {
        return props.colors;
      }
    }), null);
    return _el$8;
  })();
}
function SessionDetailsTab(props) {
  return _$createComponent3(ProseBlocks, {
    get blocks() {
      return sessionDetails(props.report, props.layout);
    },
    get colors() {
      return props.colors;
    }
  });
}
function sessionTabBody(tabId, report, plan, colors, layout) {
  switch (tabId) {
    case "tools":
      return _$createComponent3(SessionToolsTab, {
        report,
        colors,
        layout
      });
    case "history":
      return _$createComponent3(SessionHistoryTab, {
        report,
        colors,
        layout,
        get lastN() {
          return plan.lastN;
        }
      });
    case "usage":
      return _$createComponent3(SessionUsageTab, {
        report,
        colors,
        layout
      });
    case "details":
      return _$createComponent3(SessionDetailsTab, {
        report,
        colors,
        layout
      });
    default:
      return _$createComponent3(SessionOverviewTab, {
        report,
        colors,
        layout
      });
  }
}
function SessionDashboard(props) {
  const colors = paletteFrom(props.theme, props.themeMode);
  const dimensions = useTerminalDimensions3();
  const layout = createMemo3(() => layoutFor(dimensions().width));
  return _$createComponent3(DashboardShell, {
    get tabs() {
      return props.plan.tabs;
    },
    get initialTabId() {
      return props.plan.initialTabId;
    },
    colors,
    layout,
    get layer() {
      return props.layer;
    },
    header: (c, l) => {
      const model = sessionHeader(props.report, l);
      return _$createComponent3(HeaderView, {
        colors: c,
        get title() {
          return model.title;
        },
        get badge() {
          return model.badge;
        },
        get badgeTone() {
          return model.badgeTone;
        },
        get meta() {
          return model.meta;
        }
      });
    },
    body: (tabId, c, l) => sessionTabBody(tabId, props.report, props.plan, c, l)
  });
}

// src/rpc.ts
import { Rpc } from "@opencode/plugin/rpc";

// src/shared/error-codes.ts
var HOOK_ERROR_CODES = ["analysis-failed"];
var PERSIST_ERROR_CODES = [
  "worker-spawn-failed",
  "db-open-failed",
  "db-corrupt",
  "init-failed",
  "flush-failed",
  "busy-timeout",
  "hydrate-failed",
  "payload-invalid",
  "query-failed",
  "health-unavailable",
  "timeout",
  "disabled"
];

// src/rpc.ts
var stringSchema = { type: "string" };
var nonEmptyString = { type: "string", minLength: 1 };
var numberSchema = { type: "number" };
var integerSchema = { type: "integer", minimum: 0 };
var modelRefSchema = {
  type: "object",
  properties: {
    providerID: nonEmptyString,
    id: nonEmptyString,
    variant: stringSchema
  },
  required: ["providerID", "id"],
  additionalProperties: false
};
var toolGroupSchema = {
  type: "object",
  properties: {
    kind: { type: "string", enum: ["mcp-server", "other"] },
    name: stringSchema,
    attribution: { type: "string", enum: ["heuristic-prefix", "none"] }
  },
  required: ["kind", "name", "attribution"],
  additionalProperties: false
};
var toolCostSchema = {
  type: "object",
  properties: {
    id: stringSchema,
    estimatedTokens: integerSchema,
    descriptionCharacters: integerSchema,
    schemaCharacters: integerSchema,
    schemaProperties: integerSchema,
    group: toolGroupSchema
  },
  required: ["id", "estimatedTokens", "descriptionCharacters", "schemaCharacters", "schemaProperties", "group"],
  additionalProperties: false
};
var toolGroupTotalSchema = {
  type: "object",
  properties: {
    name: stringSchema,
    kind: { type: "string", enum: ["mcp-server", "other"] },
    tools: integerSchema,
    estimatedTokens: integerSchema,
    share: numberSchema,
    attribution: { type: "string", enum: ["heuristic-prefix", "none"] }
  },
  required: ["name", "kind", "tools", "estimatedTokens", "share", "attribution"],
  additionalProperties: false
};
var systemProvenanceSchema = {
  type: "object",
  properties: {
    available: { type: "boolean", enum: [false] },
    sources: { type: "array", items: {} },
    note: stringSchema
  },
  required: ["available", "sources", "note"],
  additionalProperties: false
};
var systemSchema = {
  type: "object",
  properties: {
    parts: integerSchema,
    characters: integerSchema,
    estimatedTokens: integerSchema,
    cacheHintedParts: integerSchema,
    provenance: systemProvenanceSchema
  },
  required: ["parts", "characters", "estimatedTokens", "cacheHintedParts", "provenance"],
  additionalProperties: false
};
var roleBreakdownSchema = {
  type: "object",
  properties: {
    role: stringSchema,
    messages: integerSchema,
    parts: integerSchema,
    estimatedTokens: integerSchema,
    characters: integerSchema
  },
  required: ["role", "messages", "parts", "estimatedTokens", "characters"],
  additionalProperties: false
};
var partTypeBreakdownSchema = {
  type: "object",
  properties: {
    partType: stringSchema,
    parts: integerSchema,
    estimatedTokens: integerSchema,
    characters: integerSchema,
    countedOnly: { type: "boolean" },
    note: stringSchema
  },
  required: ["partType", "parts", "estimatedTokens", "characters", "countedOnly"],
  additionalProperties: false
};
var messageSizeSchema = {
  type: "object",
  properties: {
    index: integerSchema,
    role: stringSchema,
    parts: integerSchema,
    estimatedTokens: integerSchema,
    characters: integerSchema
  },
  required: ["index", "role", "parts", "estimatedTokens", "characters"],
  additionalProperties: false
};
var categoryBreakdownSchema = {
  type: "object",
  properties: {
    category: { type: "string", enum: ["user-text", "assistant-text", "other-text", "reasoning", "tool-io", "media", "other"] },
    parts: integerSchema,
    estimatedTokens: integerSchema
  },
  required: ["category", "parts", "estimatedTokens"],
  additionalProperties: false
};
var messagesSchema = {
  type: "object",
  properties: {
    total: integerSchema,
    byRole: { type: "array", items: roleBreakdownSchema },
    byPartType: { type: "array", items: partTypeBreakdownSchema },
    categories: { type: "array", items: categoryBreakdownSchema },
    largest: { type: "array", items: messageSizeSchema }
  },
  required: ["total", "byRole", "byPartType", "categories", "largest"],
  additionalProperties: false
};
var toolIOCostSchema = {
  type: "object",
  properties: {
    name: stringSchema,
    calls: integerSchema,
    results: integerSchema,
    estimatedCallTokens: integerSchema,
    estimatedResultTokens: integerSchema,
    estimatedTokens: integerSchema
  },
  required: ["name", "calls", "results", "estimatedCallTokens", "estimatedResultTokens", "estimatedTokens"],
  additionalProperties: false
};
var toolIOSchema = {
  type: "object",
  properties: {
    totalCalls: integerSchema,
    totalResults: integerSchema,
    estimatedTokens: integerSchema,
    ranked: { type: "array", items: toolIOCostSchema },
    note: stringSchema
  },
  required: ["totalCalls", "totalResults", "estimatedTokens", "ranked", "note"],
  additionalProperties: false
};
var toolsSchema = {
  type: "object",
  properties: {
    total: integerSchema,
    estimatedTokens: integerSchema,
    ranked: { type: "array", items: toolCostSchema },
    groups: { type: "array", items: toolGroupTotalSchema },
    source: { type: "string", enum: ["context-hook-request-snapshot"] },
    attributionNote: stringSchema,
    io: toolIOSchema
  },
  required: ["total", "estimatedTokens", "ranked", "groups", "source", "attributionNote", "io"],
  additionalProperties: false
};
var scopeSchema = {
  type: "object",
  properties: {
    hook: { type: "string", enum: ["context"] },
    kinds: { type: "array", items: { type: "string", enum: ["primary"] } },
    note: stringSchema
  },
  required: ["hook", "kinds", "note"],
  additionalProperties: false
};
var estimationSchema = {
  type: "object",
  properties: {
    method: { type: "string", enum: ["heuristic-local"] },
    latinCharsPerToken: numberSchema,
    cjkCharsPerToken: numberSchema,
    remoteCalls: { type: "boolean", enum: [false] },
    note: stringSchema
  },
  required: ["method", "latinCharsPerToken", "cjkCharsPerToken", "remoteCalls", "note"],
  additionalProperties: false
};
var reportedTokensSchema = {
  type: "object",
  properties: {
    input: numberSchema,
    output: numberSchema,
    reasoning: numberSchema,
    cacheRead: numberSchema,
    cacheWrite: numberSchema
  },
  required: ["input", "output", "reasoning", "cacheRead", "cacheWrite"],
  additionalProperties: false
};
var cumulativeSchema = {
  type: "object",
  properties: {
    tokens: reportedTokensSchema,
    capturedAt: numberSchema,
    source: { type: "string", enum: ["session.usage.updated", "session.context-sum"] },
    ephemeral: { type: "boolean" }
  },
  required: ["tokens", "capturedAt", "source", "ephemeral"],
  additionalProperties: false
};
var lastStepSchema = {
  type: "object",
  properties: {
    tokens: reportedTokensSchema,
    createdAt: numberSchema,
    model: stringSchema
  },
  required: ["tokens", "createdAt", "model"],
  additionalProperties: false
};
var auxiliarySchema = {
  type: "object",
  properties: {
    source: stringSchema,
    capturedAt: numberSchema,
    tokens: reportedTokensSchema
  },
  required: ["source", "capturedAt", "tokens"],
  additionalProperties: false
};
var reportedSchema = {
  type: "object",
  properties: {
    available: { type: "boolean" },
    cumulative: cumulativeSchema,
    durableSteps: integerSchema,
    lastStep: lastStepSchema,
    auxiliary: { type: "array", items: auxiliarySchema },
    contextWindowTokens: integerSchema,
    contextWindowSource: { type: "string", enum: ["model.limit.context", "none"] },
    utilizationEstimatedPct: numberSchema,
    notes: { type: "array", items: stringSchema }
  },
  required: ["available", "contextWindowSource", "notes"],
  additionalProperties: false
};
var historyPointSchema = {
  type: "object",
  properties: {
    capturedAt: numberSchema,
    estimatedInputTokens: integerSchema,
    messageCount: integerSchema,
    systemTokens: integerSchema,
    messageTokens: integerSchema,
    toolTokens: integerSchema
  },
  required: ["capturedAt", "estimatedInputTokens", "messageCount", "systemTokens", "messageTokens", "toolTokens"],
  additionalProperties: false
};
var retentionSchema = {
  type: "object",
  properties: {
    maxSessions: integerSchema,
    maxSnapshotsPerSession: integerSchema,
    sessionsTracked: integerSchema,
    snapshotsForSession: integerSchema
  },
  required: ["maxSessions", "maxSnapshotsPerSession", "sessionsTracked", "snapshotsForSession"],
  additionalProperties: false
};
var errorInfoSchema = {
  type: "object",
  properties: {
    hookErrorCount: integerSchema,
    lastErrorAt: numberSchema,
    lastErrorCode: { type: "string", enum: [...HOOK_ERROR_CODES] }
  },
  required: ["hookErrorCount"],
  additionalProperties: false
};
var totalsSchema = {
  type: "object",
  properties: {
    estimatedInputTokens: integerSchema,
    systemTokens: integerSchema,
    messageTokens: integerSchema,
    toolTokens: integerSchema,
    systemShare: numberSchema,
    messageShare: numberSchema,
    toolShare: numberSchema
  },
  required: [
    "estimatedInputTokens",
    "systemTokens",
    "messageTokens",
    "toolTokens",
    "systemShare",
    "messageShare",
    "toolShare"
  ],
  additionalProperties: false
};
var reportOutputSchema = {
  type: "object",
  properties: {
    version: { type: "integer", enum: [1] },
    sessionID: nonEmptyString,
    agent: stringSchema,
    model: modelRefSchema,
    capturedAt: numberSchema,
    scope: scopeSchema,
    estimation: estimationSchema,
    system: systemSchema,
    messages: messagesSchema,
    tools: toolsSchema,
    totals: totalsSchema,
    history: { type: "array", items: historyPointSchema },
    reported: reportedSchema,
    retention: retentionSchema,
    errors: errorInfoSchema,
    limits: { type: "array", items: stringSchema }
  },
  required: [
    "version",
    "sessionID",
    "agent",
    "model",
    "capturedAt",
    "scope",
    "estimation",
    "system",
    "messages",
    "tools",
    "totals",
    "history",
    "reported",
    "retention",
    "errors",
    "limits"
  ],
  additionalProperties: false
};
var sessionSummarySchema = {
  type: "object",
  properties: {
    sessionID: nonEmptyString,
    agent: stringSchema,
    model: modelRefSchema,
    snapshotCount: { type: "integer", minimum: 1 },
    lastCapturedAt: numberSchema,
    lastEstimatedInputTokens: integerSchema,
    lastMessageCount: integerSchema,
    hookErrorCount: integerSchema,
    lastActiveAt: numberSchema
  },
  required: [
    "sessionID",
    "agent",
    "model",
    "snapshotCount",
    "lastCapturedAt",
    "lastEstimatedInputTokens",
    "lastMessageCount",
    "hookErrorCount",
    "lastActiveAt"
  ],
  additionalProperties: false
};
var persistenceHealthSchema = {
  type: "object",
  properties: {
    status: { type: "string", enum: ["pending", "active", "degraded", "disabled"] },
    mode: { type: "string", enum: ["sqlite-worker", "none"] },
    directory: stringSchema,
    dbPath: stringSchema,
    engine: stringSchema,
    lastErrorCode: { type: "string", enum: [...PERSIST_ERROR_CODES] },
    lastErrorAt: numberSchema,
    flushes: integerSchema,
    flushFailures: integerSchema,
    flushedSessions: integerSchema,
    lastFlushAt: numberSchema,
    dirtySessions: integerSchema,
    hydratedSessions: integerSchema,
    hydratedAt: numberSchema,
    retention: {
      type: "object",
      properties: {
        maxAgeMs: { type: "integer", minimum: 1000 },
        byteBudgetBytes: { type: "integer", minimum: 0 },
        maxSessionsPerLocation: { type: "integer", minimum: 1 }
      },
      required: ["maxAgeMs", "byteBudgetBytes", "maxSessionsPerLocation"],
      additionalProperties: false
    },
    totals: {
      type: "object",
      properties: {
        locations: integerSchema,
        sessions: integerSchema,
        snapshots: integerSchema,
        fileBytes: integerSchema,
        payloadBytes: integerSchema,
        rawBytes: integerSchema,
        compressionRatio: { type: "number", minimum: 0 }
      },
      required: ["locations", "sessions", "snapshots", "fileBytes", "payloadBytes"],
      additionalProperties: false
    }
  },
  required: ["status", "mode", "flushes", "flushFailures", "flushedSessions", "dirtySessions", "hydratedSessions", "retention"],
  additionalProperties: false
};
var globalModelBreakdownSchema = {
  type: "object",
  properties: {
    providerID: nonEmptyString,
    id: nonEmptyString,
    sessions: integerSchema,
    snapshots: integerSchema,
    avgLatestEstimatedInputTokens: integerSchema,
    peakEstimatedInputTokens: integerSchema,
    sumLatestEstimatedInputTokens: integerSchema
  },
  required: ["providerID", "id", "sessions", "snapshots", "avgLatestEstimatedInputTokens", "peakEstimatedInputTokens", "sumLatestEstimatedInputTokens"],
  additionalProperties: false
};
var globalToolSchemaTotalSchema = {
  type: "object",
  properties: {
    id: stringSchema,
    sessions: integerSchema,
    estimatedTokens: integerSchema
  },
  required: ["id", "sessions", "estimatedTokens"],
  additionalProperties: false
};
var globalToolIOTotalSchema = {
  type: "object",
  properties: {
    name: stringSchema,
    sessions: integerSchema,
    calls: integerSchema,
    results: integerSchema,
    estimatedTokens: integerSchema
  },
  required: ["name", "sessions", "calls", "results", "estimatedTokens"],
  additionalProperties: false
};
var globalSessionSampleSchema = {
  type: "object",
  properties: {
    sessionID: nonEmptyString,
    directory: stringSchema,
    agent: stringSchema,
    model: modelRefSchema,
    lastCapturedAt: numberSchema,
    lastActiveAt: numberSchema,
    snapshotCount: integerSchema,
    latestEstimatedInputTokens: integerSchema,
    peakEstimatedInputTokens: integerSchema
  },
  required: ["sessionID", "directory", "agent", "model", "lastCapturedAt", "lastActiveAt", "snapshotCount", "latestEstimatedInputTokens", "peakEstimatedInputTokens"],
  additionalProperties: false
};
var globalLocationSummarySchema = {
  type: "object",
  properties: {
    directory: stringSchema,
    workspaceID: stringSchema,
    sessions: integerSchema,
    snapshots: integerSchema,
    lastActiveAt: numberSchema
  },
  required: ["directory", "sessions", "snapshots", "lastActiveAt"],
  additionalProperties: false
};
var globalStatsOutputSchema = {
  type: "object",
  properties: {
    version: { type: "integer", enum: [1] },
    available: { type: "boolean" },
    reason: { type: "string", enum: [...PERSIST_ERROR_CODES] },
    generatedAt: numberSchema,
    coverage: { type: "string", enum: ["captured-sessions"] },
    totals: {
      type: "object",
      properties: {
        locations: integerSchema,
        sessions: integerSchema,
        snapshots: integerSchema,
        payloadBytes: integerSchema,
        rawBytes: integerSchema,
        firstCapturedAt: numberSchema,
        lastCapturedAt: numberSchema
      },
      required: ["locations", "sessions", "snapshots", "payloadBytes", "rawBytes"],
      additionalProperties: false
    },
    context: {
      type: "object",
      properties: {
        sessionsWithSnapshots: integerSchema,
        avgLatestEstimatedInputTokens: integerSchema,
        peakEstimatedInputTokens: integerSchema,
        perModel: { type: "array", items: globalModelBreakdownSchema }
      },
      required: ["sessionsWithSnapshots", "avgLatestEstimatedInputTokens", "peakEstimatedInputTokens", "perModel"],
      additionalProperties: false
    },
    usage: {
      type: "object",
      properties: {
        sessionsWithUsage: integerSchema,
        capturedThrough: numberSchema,
        tokens: reportedTokensSchema
      },
      required: ["sessionsWithUsage", "tokens"],
      additionalProperties: false
    },
    tools: {
      type: "object",
      properties: {
        schema: { type: "array", items: globalToolSchemaTotalSchema },
        io: { type: "array", items: globalToolIOTotalSchema }
      },
      required: ["schema", "io"],
      additionalProperties: false
    },
    sessions: { type: "array", items: globalSessionSampleSchema },
    locations: { type: "array", items: globalLocationSummarySchema },
    retention: {
      type: "object",
      properties: {
        byteBudgetBytes: integerSchema,
        maxAgeMs: { type: "integer", minimum: 1000 },
        maxSessionsPerLocation: { type: "integer", minimum: 1 },
        sessions: integerSchema,
        snapshots: integerSchema
      },
      required: ["byteBudgetBytes", "maxAgeMs", "maxSessionsPerLocation", "sessions", "snapshots"],
      additionalProperties: false
    },
    notes: { type: "array", items: stringSchema }
  },
  required: ["version", "available", "generatedAt", "coverage", "totals", "context", "sessions", "locations", "retention", "notes"],
  additionalProperties: false
};
var ContextDoctor = Rpc.define({
  id: "context-doctor",
  methods: {
    list: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: {
        type: "object",
        properties: { sessions: { type: "array", items: sessionSummarySchema } },
        required: ["sessions"],
        additionalProperties: false
      }
    },
    report: {
      input: {
        type: "object",
        properties: { sessionID: nonEmptyString },
        required: ["sessionID"],
        additionalProperties: false
      },
      output: reportOutputSchema,
      errors: {
        unknown_session: {
          type: "object",
          properties: {
            sessionID: nonEmptyString,
            reason: { type: "string", enum: ["no_capture", "hook_error"] },
            instanceDirectory: stringSchema,
            hookErrorCount: integerSchema,
            lastErrorCode: { type: "string", enum: [...HOOK_ERROR_CODES] }
          },
          required: ["sessionID"],
          additionalProperties: false
        },
        invalid_input: {
          type: "object",
          properties: { field: nonEmptyString },
          required: ["field"],
          additionalProperties: false
        }
      }
    },
    diagnostics: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: {
        type: "object",
        properties: {
          instanceDirectory: nonEmptyString,
          hookInvocations: integerSchema,
          capturesStored: integerSchema,
          captureFailures: integerSchema,
          lastFailureAt: numberSchema,
          lastFailureCode: { type: "string", enum: [...HOOK_ERROR_CODES] },
          sessionsWithSnapshots: integerSchema,
          sessionsWithErrorOnly: integerSchema,
          maxSessions: integerSchema,
          maxSnapshotsPerSession: integerSchema,
          persistence: persistenceHealthSchema
        },
        required: [
          "instanceDirectory",
          "hookInvocations",
          "capturesStored",
          "captureFailures",
          "sessionsWithSnapshots",
          "sessionsWithErrorOnly",
          "maxSessions",
          "maxSnapshotsPerSession"
        ],
        additionalProperties: false
      }
    },
    stats: {
      input: {
        type: "object",
        properties: { topN: { type: "integer", minimum: 1, maximum: 50 } },
        additionalProperties: false
      },
      output: globalStatsOutputSchema
    }
  },
  events: {
    captured: {
      schema: {
        type: "object",
        properties: {
          sessionID: nonEmptyString,
          capturedAt: numberSchema,
          estimatedInputTokens: integerSchema
        },
        required: ["sessionID", "capturedAt", "estimatedInputTokens"],
        additionalProperties: false
      }
    }
  }
});

// src/tui.tsx
var tui_default = Plugin.define({
  id: "context-doctor.tui",
  setup(context) {
    const doctorRpc = context.client.rpc(ContextDoctor);
    const currentLocation = () => context.location ?? context.data.location.default();
    const sessionLocation = async (sessionID) => {
      let info = context.data.session.get(sessionID);
      if (!info?.location) {
        try {
          await context.data.session.sync(sessionID);
        } catch {}
        info = context.data.session.get(sessionID);
      }
      return info?.location ?? currentLocation();
    };
    const rpc = {
      list: async () => {
        const output = await doctorRpc.list({}, {
          location: currentLocation()
        });
        return output;
      },
      report: async (sessionID) => {
        const output = await doctorRpc.report({
          sessionID
        }, {
          location: await sessionLocation(sessionID)
        });
        return output;
      },
      stats: async () => {
        const output = await doctorRpc.stats({
          topN: 15
        }, {
          location: currentLocation()
        });
        return output;
      }
    };
    const showDialog = (render) => {
      context.ui.dialog.show(render);
      context.ui.dialog.set({
        size: "xlarge",
        centered: true
      });
    };
    let busy = false;
    const run = async (args) => {
      if (busy)
        return;
      busy = true;
      try {
        await runContextDoctor({
          rpc,
          currentSessionID: () => {
            const route = context.ui.router.current();
            return route.type === "session" ? route.sessionID : undefined;
          },
          dialog: {
            select: (options) => context.ui.dialog.select(options),
            alert: (options) => context.ui.dialog.alert(options)
          },
          renderReport: (report, formatOptions) => {
            showDialog(() => _$createComponent4(SessionDashboard, {
              report,
              get plan() {
                return sessionDialogPlan(formatOptions);
              },
              get layer() {
                return context.keymap.layer;
              },
              get theme() {
                return context.theme;
              },
              get themeMode() {
                return context.themeMode;
              }
            }));
          },
          renderStats: (stats) => {
            showDialog(() => _$createComponent4(AllSessionsDashboard, {
              stats,
              get layer() {
                return context.keymap.layer;
              },
              get theme() {
                return context.theme;
              },
              get themeMode() {
                return context.themeMode;
              }
            }));
          },
          toast: (options) => context.ui.toast.show(options)
        }, args);
      } finally {
        busy = false;
      }
    };
    context.keymap.layer(() => ({
      mode: "global",
      commands: [{
        id: "context-doctor.report",
        title: "Context Doctor report",
        description: "Context analytics dashboard for the current session: estimated system/message/tool-schema tokens with tabs (Overview/Tools/History/Usage/Details). Arguments: [short|detailed|tools|all] [lastN].",
        group: "Context Doctor",
        palette: true,
        slash: {
          name: "context-doctor",
          arguments: true
        },
        suggested: true,
        run: (input) => void run(input)
      }]
    }));
  }
});
export {
  AllSessionsDashboard,
  SessionDashboard,
  dashboardCommands,
  tui_default as default,
  paletteFrom,
  runContextDoctor
};
