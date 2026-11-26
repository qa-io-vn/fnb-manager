import {
	OrderingPageFrame,
	storesInScope,
} from "../../settings/ordering/ordering-common";
import { StoreTables } from "../../settings/ordering/tables";
import { useReadyTenantScope } from "../../state/tenant-scope";

export default function BanVaMaQrPage() {
	const { tenant, stores } = useReadyTenantScope();
	return (
		<OrderingPageFrame
			key={tenant.id}
			testId="tables-page"
			introKey="settings.ordering.tablesIntro"
		>
			{(member) => (
				<StoreTables stores={storesInScope(stores, member)} member={member} />
			)}
		</OrderingPageFrame>
	);
}
