export const lazySources = [
	/src\/components\/report-card\/echarts-view\.tsx$/,
	/src\/demo\/demo-row-source\.ts$/,
	/src\/demo\/demo-analytics-source\.ts$/,
	/src\/pages\/reports\/(day|week|month|year)\/[a-z]+-page\.tsx$/,
	/src\/pages\/themes\/[a-z-]+\/[a-z-]+-page\.tsx$/,
	/src\/data\/supabase-analytics-source\.ts$/,
	/src\/pages\/settings\/settings-route\.tsx$/,
	/src\/pages\/settings\/[a-z-]+-page\.tsx$/,
	/src\/settings\/supabase-settings-source\.ts$/,
	/src\/settings\/demo-settings-source\.ts$/,
	/src\/pages\/exports\/exports-page\.tsx$/,
	/src\/datapack\/browser-pack\.ts$/,
	/src\/pages\/plans\/[a-z-]+-page\.tsx$/,
	/src\/plans\/demo-seed\.ts$/,
	/node_modules\/fflate\/esm\/browser\.js$/,
	/src\/pages\/operations\/[a-z-]+-page\.tsx$/,
	/src\/operations\/supabase-operations-source\.ts$/,
	/src\/pages\/loyalty\/[a-z-]+-page\.tsx$/,
	/src\/loyalty\/supabase-loyalty-source\.ts$/,
	/src\/loyalty\/demo-loyalty-source\.ts$/,
	/src\/settings\/rewards\/supabase-rewards-source\.ts$/,
	/src\/settings\/rewards\/demo-rewards-source\.ts$/,
	/src\/settings\/(manual|staff|notify)\/(demo|supabase)-[a-z]+-source\.ts$/,
	/src\/settings\/notify\/demo-digests\.ts$/,
	/src\/auth\/login-page\.tsx$/,
	/src\/auth\/reset-request-page\.tsx$/,
	/src\/auth\/new-password-page\.tsx$/,
	/src\/shell\/switcher\/switcher-(menu|sheet)\.tsx$/,
	/src\/state\/preferences-migration\.ts$/,
];

export const eagerSources = [];

export function isEagerSource(key, sources = eagerSources) {
	return sources.some((pattern) => pattern.test(key));
}

export function unmatchedLazySources(keys, sources = lazySources) {
	return sources.filter((pattern) => !keys.some((key) => pattern.test(key)));
}

export function isLazySource(key, sources = lazySources) {
	return sources.some((pattern) => pattern.test(key));
}
