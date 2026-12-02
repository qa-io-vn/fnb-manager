export { toDbLineKind } from "@fnb/sync";
export { AggregateStore, type StoreDayRange } from "./aggregates.js";
export {
	CAPTURE_FROM,
	captureRate,
	DEMO_DAY_START_MINUTES,
	DEMO_POS_ACCOUNT_ID,
	DEMO_SEED,
	DEMO_TENANT_ID,
	DEMO_TIME_ZONE,
	type DemoDayPlan,
	type DemoDayPlanOptions,
	type DemoRole,
	type DemoStoreDefinition,
	type DemoStoreId,
	type DemoSyncCheck,
	demoDayPlan,
	demoOpeningHours,
	demoRoleOf,
	demoRoles,
	demoStoreIds,
	demoStores,
	demoSyncCheck,
	demoTargets,
	ESTABLISHED_STORE_OPENED_ON,
	expectedInvoices,
	isClosedTetDay,
	isFirstIsoWeekOfMonth,
	isOpenOn,
	isPreTetDay,
	isPublicHoliday,
	MONTH_WEIGHTS,
	type OpeningHours,
	openingMinutes,
	salesFactor,
	UNCHECKED_DAYS_BEFORE_AS_OF,
	UNMATCHED_CHECK_DAYS_BEFORE_AS_OF,
	WEEKDAY_KEYS,
	type Weekday,
	youngStoreOpenedOn,
} from "./calendar.js";
export {
	DemoDayCache,
	type DemoDayCacheOptions,
	type DemoDayRewrite,
	nextTask,
	RAW_DAY_RETENTION_DAYS,
	sharedDemoDays,
} from "./days.js";
export {
	DEMO_BILL_DISCOUNT_NAME,
	DEMO_CASHIERS,
	DEMO_ITEM_PROMOTION_NAME,
	DEMO_LUCKY_DRAW_PROMOTION,
	DEMO_UNCATEGORISED_ITEM,
	type DemoCashier,
	demoCashierFor,
	dressDemoCatalogItem,
	dressDemoDay,
	dressDemoPromotionName,
} from "./dressing.js";
export {
	holidayKindOn,
	isExcludedDemoDay,
	isHolidayDay,
	isTetWindowDay,
} from "./excluded.js";
export { hourProfile } from "./functions/hour-profile.js";
export { hourWeekdayHeatmap } from "./functions/hour-weekday-heatmap.js";
export { soldDates } from "./functions/item-summary.js";
export {
	isMetricValueId,
	METRIC_VALUE_IDS,
	type MetricValueArgs,
	metricValue,
} from "./functions/metric-value.js";
export { openingHoursPresent } from "./functions/opening-hours.js";
export { openingProductivity } from "./functions/opening-productivity.js";
export { seriesBuckets } from "./functions/period-series.js";
export {
	type DemoCatalogPromotion,
	demoPromotionCatalogue,
} from "./functions/promotion-catalogue.js";
export { rangeTotals } from "./functions/range-totals.js";
export { reportSettingsOf } from "./functions/report-settings-of.js";
export {
	type BaselineSample,
	baselineOf,
	baselineSamples,
	type SameWeekdayBaselineRow,
	sameWeekdayBaseline,
} from "./functions/same-weekday-baseline.js";
export { scoreShift, shiftsBetween } from "./functions/shift-review.js";
export {
	firstSalesOn,
	historyStart,
	lastSalesOn,
} from "./functions/store-coverage.js";
export {
	type DailySalesRow,
	type DailySums,
	dailySales,
	EMPTY_TOTALS,
	type Handler,
	type HandlerArgs,
	type HandlerContext,
	type HourlySalesRow,
	hourlySales,
	INVALID_PARAMETER_VALUE,
	invalid,
	isExcludedFor,
	MAX_REPORT_ROWS,
	type PeriodTotals,
	periodTotals,
	requireCompareRange,
	requireDateRange,
	requireReportRows,
	requireStoreIds,
	sumDaily,
	totalsOf,
} from "./functions/support.js";
export {
	type AdjustmentEvent,
	type AttachAggregate,
	aggregateStoreDay,
	type DailyAggregate,
	type DiscountedInvoice,
	type DiscountedItem,
	type DiscountRow,
	type DrinkAttach,
	effectivePaymentKind,
	feeEstimateMinor,
	type HourlyAggregate,
	type ItemAggregate,
	minorUnits,
	PAIR_SEPARATOR,
	type PaymentAggregate,
	type PromotionUsage,
	pairKey,
	type ReceiptNumbers,
	receiptNumbersOf,
	type ShiftAggregate,
	type ShiftSales,
	type SizeAggregate,
	type StoreDayAggregates,
	saleDiscountRows,
	thousandths,
} from "./ingest.js";
export {
	type CategoryOverride,
	DEFAULT_INGEST_MAPPINGS,
	type DemoFeeRate,
	type DemoRoleName,
	FeeRateTable,
	type IngestMappings,
	RoleTable,
} from "./mappings.js";
export {
	demoMenu,
	isOnMenu,
	LAUNCHED_DRINKS,
	launchDate,
	type MenuVariant,
	menuVariantFor,
	PRICE_STEP_FROM,
	RETIRED_DRINK,
	RETIRED_FROM,
	SEASONAL_DRINK,
} from "./menus.js";
export {
	DEMO_ALERT_RULE_CATALOG,
	DEMO_GLOBAL_CHANNEL_POLICIES,
	type DemoAlertRuleCatalogRow,
	type DemoGlobalChannelPolicy,
	type DemoSeverity,
} from "./notify-catalogue.js";
export {
	count,
	decimal,
	float8ToNumeric,
	formatFloat8,
	money,
	numericToFloat8,
	PgDecimal,
	percentileContMedian,
	quantity,
	roundedMedian,
	roundedRatio,
	stddevSample,
} from "./pg-numeric.js";
export {
	currentDemoAsOf,
	DEMO_LANGUAGES,
	DEMO_LEGAL_DOCUMENT_KINDS,
	DEMO_LEGAL_FORMS,
	DEMO_PERIOD_KINDS,
	DEMO_PRIVACY_NOTICE_TITLE,
	DEMO_TENANT_PROFILE,
	type DemoHoliday,
	type DemoItemCost,
	type DemoLanguage,
	type DemoLegalDocument,
	type DemoLegalDocumentKind,
	type DemoLegalForm,
	type DemoSettingsSnapshot,
	DemoSettingsStore,
	type DemoStoreProfile,
	type DemoTarget,
	type DemoTenantProfile,
	demoLegalDocuments,
	demoSettings,
	demoStoreProfiles,
	demoTargetRows,
	LEGAL_BODY_MAX_LENGTH,
	LEGAL_TITLE_MAX_LENGTH,
	LEGAL_VERSION_PATTERN,
	legalDraftSkeleton,
	legalVersionLabel,
	type PaymentKindOverride,
} from "./settings.js";
export {
	DemoSettingsError,
	type DemoSettingsRefusal,
} from "./settings-checks.js";
export {
	createDemoAnalyticsSource,
	type DemoAnalyticsSource,
	type DemoAnalyticsSourceOptions,
	handlers,
	reads,
} from "./source.js";
export {
	createDemoReportSource,
	type DemoReportSource,
	type DemoReportSourceOptions,
	themeHandlers,
	themeReads,
} from "./theme-source.js";
