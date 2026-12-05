import { FlowBack } from "@fnb/ordering";
import { SettingsScreen } from "../settings/settings-screen";

// Tôi → Cài đặt `/cai-dat` in the ordering build: the language (screen 28, ADR-080) and the account settings that
// exist (the member's card, "Dừng nhận tin", the deletion request and the legal texts), on a screen of their own since
// C08 took over the tab, titled "Cài đặt" as the row that opens it. A deletion
// request sent here forgets the last delivery's details kept on the phone, as one sent from C19 does: the route
// (ordering-app) hands the ordering state's forgetDeliveryDetails in, so this chunk needs nothing of it.
export function OrderingSettingsScreen({
	onDeletionRequested,
}: {
	readonly onDeletionRequested: () => void;
}) {
	return (
		<>
			<div className="px-4 pt-4">
				<FlowBack to="/tai-khoan" />
			</div>
			<SettingsScreen
				onDeletionRequested={onDeletionRequested}
				titleKey="me.settings"
			/>
		</>
	);
}
