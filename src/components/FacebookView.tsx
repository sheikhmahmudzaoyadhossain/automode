import { Share2 } from 'lucide-react';

export function FacebookView() {
  return (
    <div className="rounded-2xl border border-slate-800/80 bg-[#0f1623] p-8 text-center">
      <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-blue-500/15 text-blue-400 ring-1 ring-blue-500/30">
        <Share2 className="h-6 w-6" />
      </div>
      <h2 className="text-base font-bold text-white">Facebook Page Auto-Poster</h2>
      <p className="mx-auto mt-2 max-w-md text-xs leading-relaxed text-slate-400">
        This modular integration is ready for your Facebook Graph API Page Access Token.
        The queue already tracks <code className="text-slate-300">facebook_status</code> per
        video so you can enable automatic Facebook Page posting in a future update without
        schema changes.
      </p>
      <span className="mt-4 inline-block rounded-full border border-slate-700 bg-slate-800 px-3 py-1 text-[11px] font-semibold text-slate-300">
        Coming Soon
      </span>
    </div>
  );
}
