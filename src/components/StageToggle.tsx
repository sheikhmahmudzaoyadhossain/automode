interface StageToggleProps {
  label: string;
  isAuto: boolean;
  onToggle: () => void;
}

export function StageToggle({ label, isAuto, onToggle }: StageToggleProps) {
  return (
    <button
      type="button"
      onClick={onToggle}
      className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-[11px] font-bold transition ${
        isAuto
          ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
          : 'border-amber-500/40 bg-amber-500/15 text-amber-300'
      }`}
    >
      <span
        className={`h-1.5 w-1.5 rounded-full ${
          isAuto ? 'bg-emerald-400' : 'bg-amber-400'
        }`}
      />
      <span>{label}:</span>
      <span>{isAuto ? 'AUTO' : 'MANUAL'}</span>
    </button>
  );
}
