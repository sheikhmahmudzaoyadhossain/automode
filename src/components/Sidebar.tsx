import {
  Camera,
  Globe,
  HardDrive,
  History,
  Link2,
  Send,
  Settings,
  Share2,
  UploadCloud,
  Zap,
} from 'lucide-react';
import type { NavTab } from '../types/automation';

interface SidebarProps {
  activeTab: NavTab;
  onSelect: (tab: NavTab) => void;
  queueCount: number;
  siteName: string;
  siteLogoUrl: string;
  scanIntervalMinutes: number;
}

const NAV_ITEMS: Array<{
  id: NavTab;
  label: string;
  icon: typeof Globe;
  badge?: string;
}> = [
  { id: 'scraper', label: 'Scraper', icon: Globe },
  { id: 'uploader', label: 'Auto Uploader', icon: UploadCloud },
  { id: 'links', label: 'Direct Links', icon: Link2 },
  { id: 'telegram', label: 'Telegram Bot', icon: Send },
  { id: 'facebook', label: 'Facebook Page', icon: Share2 },
  { id: 'instagram', label: 'Instagram', icon: Camera },
  { id: 'history', label: 'Log History', icon: History },
  { id: 'r2', label: 'R2 Storage', icon: HardDrive },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export function Sidebar({
  activeTab,
  onSelect,
  queueCount,
  siteName,
  siteLogoUrl,
  scanIntervalMinutes,
}: SidebarProps) {
  const intervalLabel =
    scanIntervalMinutes >= 60 && scanIntervalMinutes % 60 === 0
      ? `${scanIntervalMinutes}-min (${scanIntervalMinutes / 60}h)`
      : `${scanIntervalMinutes}-min`;
  return (
    <aside className="hidden w-60 shrink-0 flex-col border-r border-slate-800/80 bg-[#0b1120] md:flex">
      <div className="flex h-16 items-center gap-3 border-b border-slate-800/80 px-5">
        {siteLogoUrl ? (
          <img
            src={siteLogoUrl}
            alt={siteName}
            className="h-9 w-9 shrink-0 rounded-xl border border-slate-700 object-cover"
          />
        ) : (
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400 ring-1 ring-emerald-500/30">
            <Zap className="h-5 w-5" />
          </div>
        )}
        <div className="min-w-0">
          <div className="truncate text-sm font-bold tracking-tight text-white">
            {siteName || 'AutoMode'}
          </div>
          <div className="text-[11px] font-medium text-slate-500">Videoulta Engine</div>
        </div>
      </div>

      <nav className="flex-1 space-y-1 p-3">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelect(item.id)}
              className={`flex w-full items-center justify-between rounded-xl px-3.5 py-2.5 text-sm font-medium transition ${
                active
                  ? 'bg-emerald-500/15 text-emerald-400 ring-1 ring-emerald-500/30'
                  : 'text-slate-400 hover:bg-slate-800/60 hover:text-slate-200'
              }`}
            >
              <span className="flex items-center gap-3">
                <Icon className="h-4 w-4" />
                {item.label}
              </span>
              {item.badge ? (
                <span className="rounded-md bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold text-slate-400">
                  {item.badge}
                </span>
              ) : item.id === 'uploader' && queueCount > 0 ? (
                <span className="rounded-md bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
                  {queueCount}
                </span>
              ) : null}
            </button>
          );
        })}
      </nav>

      <div className="border-t border-slate-800/80 p-4">
        <div className="rounded-xl border border-slate-800 bg-[#090d16] p-3">
          <div className="text-[11px] font-semibold text-slate-300">Cloudflare + GitHub</div>
          <div className="mt-1 text-[11px] text-slate-500">
            PC-off {intervalLabel} cron active via GitHub Actions
          </div>
        </div>
      </div>
    </aside>
  );
}

interface MobileBottomNavProps {
  activeTab: NavTab;
  onSelect: (tab: NavTab) => void;
  queueCount: number;
}

export function MobileBottomNav({ activeTab, onSelect, queueCount }: MobileBottomNavProps) {
  return (
    <nav
      aria-label="Mobile navigation"
      className="fixed inset-x-0 bottom-0 z-40 border-t border-slate-800/90 bg-[#0b1120]/95 backdrop-blur-md md:hidden"
      style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
    >
      <div className="no-scrollbar flex items-stretch gap-1 overflow-x-auto px-1.5 py-1.5">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelect(item.id)}
              className={`relative flex min-h-[48px] min-w-[70px] shrink-0 flex-1 flex-col items-center justify-center gap-1 rounded-xl px-2 py-1 text-[10px] font-semibold whitespace-nowrap transition ${
                active
                  ? 'bg-emerald-500/15 text-emerald-400 ring-1 ring-emerald-500/30'
                  : 'text-slate-400 hover:bg-slate-800/60 hover:text-slate-200'
              }`}
            >
              <Icon className="h-4 w-4 shrink-0" />
              <span>{item.label}</span>
              {item.id === 'uploader' && queueCount > 0 && (
                <span className="absolute top-1 right-1.5 rounded-full bg-amber-500/20 px-1.5 py-0.2 text-[9px] font-bold text-amber-300 ring-1 ring-amber-500/40">
                  {queueCount}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </nav>
  );
}
