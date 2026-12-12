import { HugeiconsIcon } from "@hugeicons/react"
import {
  SquareLock02Icon, Key01Icon, CreditCardIcon, BankIcon, Wallet01Icon, UserIcon, Note01Icon, FingerPrintIcon,
  Copy01Icon, ViewIcon, ViewOffIcon, Search01Icon, Settings01Icon, Logout01Icon, Clock01Icon, Delete02Icon,
  Mail01Icon, SmartPhone01Icon, ComputerIcon, Add01Icon, StarIcon, LinkSquare02Icon, QrCodeIcon, CommandLineIcon,
  ArrowLeft01Icon, Folder01Icon, Refresh01Icon, Alert02Icon, CloudIcon, UserIdVerificationIcon, GridViewIcon,
  SecurityPasswordIcon, UserGroupIcon, Shield01Icon,
} from "@hugeicons/core-free-icons"

type P = { className?: string; size?: number; strokeWidth?: number }
const mk = (icon: typeof Key01Icon) => (p: P) => <HugeiconsIcon icon={icon} size={p.size ?? 18} strokeWidth={p.strokeWidth ?? 1.8} className={p.className} />

export const Lock = mk(SquareLock02Icon)
export const KeyI = mk(Key01Icon)
export const CardI = mk(CreditCardIcon)
export const BankI = mk(BankIcon)
export const WalletI = mk(Wallet01Icon)
export const UserI = mk(UserIcon)
export const NoteI = mk(Note01Icon)
export const PasskeyI = mk(FingerPrintIcon)
export const CopyI = mk(Copy01Icon)
export const EyeI = mk(ViewIcon)
export const EyeOffI = mk(ViewOffIcon)
export const SearchI = mk(Search01Icon)
export const SettingsI = mk(Settings01Icon)
export const LogoutI = mk(Logout01Icon)
export const ClockI = mk(Clock01Icon)
export const TrashI = mk(Delete02Icon)
export const MailI = mk(Mail01Icon)
export const PhoneI = mk(SmartPhone01Icon)
export const ComputerI = mk(ComputerIcon)
export const AddI = mk(Add01Icon)
export const StarI = mk(StarIcon)
export const LinkI = mk(LinkSquare02Icon)
export const QrI = mk(QrCodeIcon)
export const SshI = mk(CommandLineIcon)
export const BackI = mk(ArrowLeft01Icon)
export const FolderI = mk(Folder01Icon)
export const RefreshI = mk(Refresh01Icon)
export const AlertI = mk(Alert02Icon)
export const CloudI = mk(CloudIcon)
export const IdI = mk(UserIdVerificationIcon)
export const AllI = mk(GridViewIcon)
export const TwoFaI = mk(SecurityPasswordIcon)
export const TeamI = mk(UserGroupIcon)
export const ShieldI = mk(Shield01Icon)
