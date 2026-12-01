import type { RestClient } from "../data/rest-client";
import {
	LANGUAGE_FUNCTIONS,
	readSetLanguageAnswer,
	setLanguageArgs,
} from "../ordering/language-contract";
import {
	CUSTOMER_FUNCTIONS,
	claimArgs,
	confirmBillArgs,
	counterClaimArgs,
	disputeBillArgs,
	type LoyaltyClient,
	memberCodeArgs,
	readBillConfirmResult,
	readBillDisputeResult,
	readClaimResult,
	readCounterClaimResult,
	readCustomerHome,
	readDeletionRequest,
	readMarketingStop,
	readMemberCode,
	readRedeemResult,
	readRewards,
	readVouchers,
	readWallet,
	redeemArgs,
	rewardsArgs,
} from "./contract";

export function createRestLoyaltyClient(rest: RestClient): LoyaltyClient {
	return {
		async home() {
			return readCustomerHome(await rest.rpc(CUSTOMER_FUNCTIONS.home));
		},
		async wallet() {
			return readWallet(await rest.rpc(CUSTOMER_FUNCTIONS.wallet));
		},
		async rewards(store) {
			return readRewards(
				await rest.rpc(CUSTOMER_FUNCTIONS.rewards, rewardsArgs(store)),
			);
		},
		async redeem(couponId, store) {
			return readRedeemResult(
				await rest.rpc(CUSTOMER_FUNCTIONS.redeem, redeemArgs(couponId, store)),
			);
		},
		async vouchers() {
			return readVouchers(await rest.rpc(CUSTOMER_FUNCTIONS.vouchers));
		},
		async memberCode(store) {
			return readMemberCode(
				await rest.rpc(CUSTOMER_FUNCTIONS.memberCode, memberCodeArgs(store)),
			);
		},
		async submitClaim(input) {
			return readClaimResult(
				await rest.rpc(CUSTOMER_FUNCTIONS.submitClaim, claimArgs(input)),
			);
		},
		async stopMarketing() {
			return readMarketingStop(
				await rest.rpc(CUSTOMER_FUNCTIONS.stopMarketing),
			);
		},
		async requestDeletion() {
			return readDeletionRequest(
				await rest.rpc(CUSTOMER_FUNCTIONS.requestDeletion),
			);
		},
		async confirmBill(billId, total) {
			return readBillConfirmResult(
				await rest.rpc(
					CUSTOMER_FUNCTIONS.confirmBill,
					confirmBillArgs(billId, total),
				),
			);
		},
		async setLanguage(language) {
			return readSetLanguageAnswer(
				await rest.rpc(
					LANGUAGE_FUNCTIONS.setLanguage,
					setLanguageArgs(language),
				),
			);
		},
		async disputeBill(billId) {
			return readBillDisputeResult(
				await rest.rpc(CUSTOMER_FUNCTIONS.disputeBill, disputeBillArgs(billId)),
			);
		},
		async submitCounterClaim(input) {
			return readCounterClaimResult(
				await rest.rpc(
					CUSTOMER_FUNCTIONS.submitCounterClaim,
					counterClaimArgs(input),
				),
			);
		},
	};
}
