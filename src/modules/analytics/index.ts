export {
  aggregatePlans,
  aggregateVolume,
  computeTrend,
  type Delta,
  normalizeSport,
  type PairInput,
  type PlanInput,
  type PlanReport,
  type PlanStats,
  type SportVolume,
  type TimeComparison,
  type TrendPoint,
  type TrendSeries,
  type VolumeActivity,
  type VolumeReport,
  type VolumeStats,
} from "./aggregate";
export { formatDelta, formatOf, formatPercent, withKnown } from "./format";
export {
  DASHBOARD_ACTIVITY_LIMIT,
  type DashboardData,
  type DashboardParams,
  loadDashboard,
} from "./load";
export {
  buildPeriods,
  DEFAULT_PERIOD_COUNT,
  DEFAULT_PERIOD_KIND,
  PERIOD_COUNTS,
  type Period,
  type PeriodKind,
  type PeriodSet,
  parsePeriodCount,
  parsePeriodKind,
  shiftAnchor,
} from "./periods";
export { aggregateStrength, buildStrengthView, type StrengthWeekStats } from "./strength";
export {
  buildDashboardView,
  buildKpiTiles,
  type DashboardQuery,
  type DashboardView,
  dashboardHref,
  ESTIMATE_LABEL,
  type KpiTile,
  navTargets,
  parseDashboardQuery,
  planCells,
  sportLabel,
  volumeCell,
} from "./view";
