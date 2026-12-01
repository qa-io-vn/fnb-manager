import { useLanguageChoice } from "@fnb/zalo-mini/react";
import { useEffect, useRef } from "react";
import { useCustomerData } from "./customer-data";

// The customer's language between the phone and the member's profile (ADR-080, screen 28), once per signed-in member
// each time the app opens: a phone that never chose takes the language kept on the profile (a member who chose English
// on another phone reads English here too); a phone that chose and differs from the profile saves its choice there
// (a save that failed in Cài đặt, or a visitor who chose and then joined). A visitor's choice stays on the phone.

export function LanguageSync() {
	const choice = useLanguageChoice();
	const { member, home, client, session } = useCustomerData();
	const customerId = session?.customer.customerId ?? null;
	const synced = useRef<string | null>(null);
	useEffect(() => {
		if (
			choice === null ||
			!member ||
			customerId === null ||
			client === null ||
			home.status !== "ready" ||
			synced.current === customerId
		)
			return;
		synced.current = customerId;
		const profile = home.data.language ?? "follow_zalo";
		if (!choice.chosen) {
			if (profile !== "follow_zalo") choice.choose(profile);
			return;
		}
		if (profile !== choice.choice)
			client.setLanguage(choice.choice).then(
				() => undefined,
				() => undefined,
			);
	}, [choice, member, customerId, client, home]);
	return null;
}
