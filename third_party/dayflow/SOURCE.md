# Dayflow interval adaptation

Upstream: https://github.com/JerryZLiu/Dayflow
Fixed revision: b9480f410eaa9f69627605c97b7983154ea00810
Copyright (c) 2025 Jerry Liu. MIT license retained verbatim in LICENSE.

`contracts/day-activity.ts` adapts these small interval operations into TypeScript:

- `Dayflow/Dayflow/Core/Analysis/IdleBatchClassifier.swift`, lines 137–167,
  `mergeCoverageSegments`: clipped, ordered interval union.
- Same file, lines 170–192, `invertedCoverageSegments`: gaps inside known endpoints.

The adaptation accepts existing FocusDesk measured foreground/capture-gap intervals.
It adds no pixel storage, input monitoring, idle classification, theme inference,
clock snapping, gap tolerance or new sampling permission. Missing coverage stays
unknown. Semantic work threads and their original source IDs are unchanged.

Dayflow's default idle thresholds, ten-minute card rule, generated clock labels,
recording projection into future time, and display-only overlap trimming are not
part of this port. All application logic outside the two credited interval
operations is FocusDesk integration code.
