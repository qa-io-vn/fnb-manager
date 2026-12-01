export {
	CUSTOMER_LANGUAGES,
	type CustomerLanguage,
	DEFAULT_CUSTOMER_LANGUAGE,
	effectiveLanguage,
	isCustomerLanguage,
	LANGUAGE_FUNCTIONS,
	readCustomerLanguage,
	readSetLanguageAnswer,
	type SetLanguageAnswer,
	setLanguageArgs,
} from "../ordering/language-contract";
export * from "./contract";
export { createRestLoyaltyClient } from "./rest-loyalty-client";
