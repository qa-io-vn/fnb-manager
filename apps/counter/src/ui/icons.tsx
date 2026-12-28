import type { ReactNode } from "react";

/** Line icons in the style of the tab bar (24 px box, 1.8 stroke); decorative, so hidden from assistive technology. */
function Icon({
	children,
	size = 24,
}: {
	readonly children: ReactNode;
	readonly size?: number;
}) {
	return (
		<svg
			aria-hidden="true"
			width={size}
			height={size}
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth={1.8}
			strokeLinecap="round"
			strokeLinejoin="round"
			className="shrink-0"
		>
			{children}
		</svg>
	);
}

type P = { readonly size?: number };

export const ReceiptIcon = (p: P) => (
	<Icon {...p}>
		<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z" />
		<path d="M9 8h6M9 12h6M9 16h3" />
	</Icon>
);
export const TableIcon = (p: P) => (
	<Icon {...p}>
		<path d="M4 8h16M6 8v11M18 8v11M4 5h16" />
	</Icon>
);
export const CupIcon = (p: P) => (
	<Icon {...p}>
		<path d="M5 9h11v5a5 5 0 0 1-5 5h-1a5 5 0 0 1-5-5z" />
		<path d="M16 10h1.5a2.5 2.5 0 0 1 0 5H16M9 3v3M12 3v3" />
	</Icon>
);
export const BowlIcon = (p: P) => (
	<Icon {...p}>
		<path d="M4 11h16a8 8 0 0 1-16 0zM8.5 20.5h7" />
		<path d="M9 4v3M12 3v3M15 4v3" />
	</Icon>
);
export const ClockIcon = (p: P) => (
	<Icon {...p}>
		<circle cx="12" cy="12" r="8.5" />
		<path d="M12 7v5l3 2" />
	</Icon>
);
export const ChartIcon = (p: P) => (
	<Icon {...p}>
		<path d="M4 20h16M7 16v-5M12 16V7M17 16v-8" />
	</Icon>
);
export const BellIcon = (p: P) => (
	<Icon {...p}>
		<path d="M6 16V11a6 6 0 1 1 12 0v5l1.5 2h-15z" />
		<path d="M10 20a2 2 0 0 0 4 0" />
	</Icon>
);
export const BellOffIcon = (p: P) => (
	<Icon {...p}>
		<path d="M6 16V11a6 6 0 0 1 9.5-4.9M18 11v5l1.5 2h-15" />
		<path d="M4 4l16 16" />
	</Icon>
);
export const PrinterIcon = (p: P) => (
	<Icon {...p}>
		<path d="M7 9V4h10v5M7 17H5a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-2" />
		<path d="M7 14h10v6H7z" />
	</Icon>
);
export const PlusIcon = (p: P) => (
	<Icon {...p}>
		<path d="M12 5v14M5 12h14" />
	</Icon>
);
export const CheckIcon = (p: P) => (
	<Icon {...p}>
		<path d="M5 12.5l4.5 4.5L19 7.5" />
	</Icon>
);
export const CloseIcon = (p: P) => (
	<Icon {...p}>
		<path d="M6 6l12 12M18 6L6 18" />
	</Icon>
);
export const BackIcon = (p: P) => (
	<Icon {...p}>
		<path d="M15 5l-7 7 7 7" />
	</Icon>
);
export const SearchIcon = (p: P) => (
	<Icon {...p}>
		<circle cx="11" cy="11" r="6.5" />
		<path d="M16 16l4 4" />
	</Icon>
);
export const AlertIcon = (p: P) => (
	<Icon {...p}>
		<path d="M12 4l9 16H3z" />
		<path d="M12 10v4M12 17v.5" />
	</Icon>
);
export const LockIcon = (p: P) => (
	<Icon {...p}>
		<rect x="5" y="11" width="14" height="9" rx="2" />
		<path d="M8 11V8a4 4 0 0 1 8 0v3" />
	</Icon>
);
export const UserIcon = (p: P) => (
	<Icon {...p}>
		<circle cx="12" cy="8" r="3.5" />
		<path d="M5 20a7 7 0 0 1 14 0" />
	</Icon>
);
export const QrIcon = (p: P) => (
	<Icon {...p}>
		<path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 18h2v2h-2zM14 18h2" />
	</Icon>
);
export const TrashIcon = (p: P) => (
	<Icon {...p}>
		<path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13" />
	</Icon>
);
export const WifiOffIcon = (p: P) => (
	<Icon {...p}>
		<path d="M4 9a12 12 0 0 1 16 0M7 12.5a7.5 7.5 0 0 1 10 0M10 16a3 3 0 0 1 4 0M12 19.5v.5" />
		<path d="M4 4l16 16" />
	</Icon>
);
export const NoteIcon = (p: P) => (
	<Icon {...p}>
		<path d="M5 19l1-4L15.5 5.5a2 2 0 0 1 3 3L9 18z" />
	</Icon>
);
export const LogoutIcon = (p: P) => (
	<Icon {...p}>
		<path d="M14 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4M10 8l-4 4 4 4M6 12h9" />
	</Icon>
);
export const GiftIcon = (p: P) => (
	<Icon {...p}>
		<rect x="4" y="9" width="16" height="11" rx="1.5" />
		<path d="M3 9h18M12 9v11M12 9c-2-4-6-4-6-1.5S9 9 12 9zM12 9c2-4 6-4 6-1.5S15 9 12 9z" />
	</Icon>
);
export const UpgradeIcon = (p: P) => (
	<Icon {...p}>
		<path d="M8 20h8l1.5-10h-11zM12 3v4M9.5 5.5L12 3l2.5 2.5" />
	</Icon>
);
export const PercentIcon = (p: P) => (
	<Icon {...p}>
		<path d="M18 6L6 18" />
		<circle cx="7.5" cy="7.5" r="2.5" />
		<circle cx="16.5" cy="16.5" r="2.5" />
	</Icon>
);
export const TagIcon = (p: P) => (
	<Icon {...p}>
		<path d="M4 4h7l9 9-7 7-9-9z" />
		<circle cx="8.5" cy="8.5" r="1.5" />
	</Icon>
);
export const CopyIcon = (p: P) => (
	<Icon {...p}>
		<rect x="8" y="8" width="12" height="12" rx="2" />
		<path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3" />
	</Icon>
);
/** delivery (the design spec's generic set: a scooter) */
export const ScooterIcon = (p: P) => (
	<Icon {...p}>
		<circle cx="6" cy="17" r="2.5" />
		<circle cx="18" cy="17" r="2.5" />
		<path d="M8.5 17h7M15.5 17l-2-8h-3M13.5 9h3l2 5.5M4 13h5l1.5 4" />
	</Icon>
);
export const PhoneIcon = (p: P) => (
	<Icon {...p}>
		<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a1 1 0 0 1-1 1A16 16 0 0 1 4 5a1 1 0 0 1 1-1z" />
	</Icon>
);
export const MapPinIcon = (p: P) => (
	<Icon {...p}>
		<path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z" />
		<circle cx="12" cy="10" r="2.5" />
	</Icon>
);
/** the iPOS bill's photo (ADR-079) */
export const CameraIcon = (p: P) => (
	<Icon {...p}>
		<path d="M4 8h3l1.5-2.5h7L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z" />
		<circle cx="12" cy="13" r="3.5" />
	</Icon>
);
export const CashIcon = (p: P) => (
	<Icon {...p}>
		<rect x="3" y="6.5" width="18" height="11" rx="1.5" />
		<circle cx="12" cy="12" r="2.5" />
		<path d="M6.5 9.5v5M17.5 9.5v5" />
	</Icon>
);
export const BankIcon = (p: P) => (
	<Icon {...p}>
		<path d="M3.5 9.5L12 4.5l8.5 5M5 10v7M9.5 10v7M14.5 10v7M19 10v7M3.5 19.5h17" />
	</Icon>
);
export const StarIcon = (p: P) => (
	<Icon {...p}>
		<path d="M12 4l2.4 5 5.4.6-4 3.7 1.1 5.4L12 16l-4.9 2.7 1.1-5.4-4-3.7 5.4-.6z" />
	</Icon>
);
/** the handle of a row that can be dragged (Thực đơn và giá, ADR-080) */
export const GripIcon = (p: P) => (
	<Icon {...p}>
		<circle cx="9" cy="6" r="1.2" fill="currentColor" />
		<circle cx="15" cy="6" r="1.2" fill="currentColor" />
		<circle cx="9" cy="12" r="1.2" fill="currentColor" />
		<circle cx="15" cy="12" r="1.2" fill="currentColor" />
		<circle cx="9" cy="18" r="1.2" fill="currentColor" />
		<circle cx="15" cy="18" r="1.2" fill="currentColor" />
	</Icon>
);
export const ImageIcon = (p: P) => (
	<Icon {...p}>
		<rect x="3.5" y="5" width="17" height="14" rx="2" />
		<circle cx="9" cy="10" r="1.8" />
		<path d="M4 17l5-4.5 4 3.5 3-2.5 4.5 4" />
	</Icon>
);
/** an English text that is missing */
export const GlobeIcon = (p: P) => (
	<Icon {...p}>
		<circle cx="12" cy="12" r="8.5" />
		<path d="M3.5 12h17M12 3.5c2.5 2.6 3.5 5.5 3.5 8.5s-1 5.9-3.5 8.5c-2.5-2.6-3.5-5.5-3.5-8.5s1-5.9 3.5-8.5z" />
	</Icon>
);
export const UpIcon = (p: P) => (
	<Icon {...p}>
		<path d="M6 14l6-6 6 6" />
	</Icon>
);
export const DownIcon = (p: P) => (
	<Icon {...p}>
		<path d="M6 10l6 6 6-6" />
	</Icon>
);
/** hidden from the customer app */
export const EyeOffIcon = (p: P) => (
	<Icon {...p}>
		<path d="M4 4l16 16M10 6.3A9 9 0 0 1 12 6c5 0 8.5 4.5 9 6-.3.9-1.3 2.4-2.8 3.7M6.5 7.6C4.6 8.9 3.4 10.8 3 12c.5 1.5 4 6 9 6 1.5 0 2.9-.4 4.1-1" />
		<path d="M10 10.2a2.5 2.5 0 0 0 3.6 3.5" />
	</Icon>
);
