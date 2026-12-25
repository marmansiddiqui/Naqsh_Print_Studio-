import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  Redo2,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Undo2,
} from 'lucide-react';
import type { BackendConnectionState, WorkflowStep } from '@/src/types/studio';

interface StudioHeaderProps {
  connection: BackendConnectionState;
  hasImage: boolean;
  hasSelection: boolean;
  hasExtraction: boolean;
  hasMaskEdits: boolean;
  perspectiveEnabled: boolean;
  hasExport: boolean;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onResetSelections: () => void;
  onRefreshHealth: () => void;
  onFocusConnection: () => void;
  mobileInspectorOpen?: boolean;
  onToggleMobileInspector?: () => void;
}

export function StudioHeader({
  connection,
  hasImage,
  hasSelection,
  hasExtraction,
  hasMaskEdits,
  perspectiveEnabled,
  hasExport,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onResetSelections,
  onRefreshHealth,
  onFocusConnection,
  mobileInspectorOpen = false,
  onToggleMobileInspector,
}: StudioHeaderProps) {
  const isChecking = connection.status === 'checking';
  const isConnected = connection.status === 'connected';
  const isDegraded = isConnected && connection.data.status !== 'ok';

  const workflowSteps: WorkflowStep[] = [
    { id: 'upload', label: 'Upload', phase: 2, active: hasImage },
    { id: 'area', label: 'Select Area', phase: 2, active: hasSelection },
    { id: 'extract', label: 'Extract', phase: 3, active: hasExtraction },
    { id: 'mask', label: 'Mask', phase: 4, active: hasMaskEdits },
    { id: 'perspective', label: 'Perspective', phase: 4, active: perspectiveEnabled },
    { id: 'export', label: 'Export', phase: 5, active: hasExport },
  ];

  return (
    <header className="h-14 shrink-0 border-b border-studio-border bg-studio-panel px-2.5 sm:px-4 lg:px-5 flex items-center justify-between gap-2 sm:gap-4 lg:gap-6">
      <div className="flex items-center gap-2 sm:gap-2.5 min-w-0 shrink">
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          className="text-accent shrink-0"
        >
          <rect x="4" y="4" width="16" height="16" rx="2" stroke="currentColor" strokeWidth="1.75" />
          <path d="M12 1v5M12 18v5M1 12h5M18 12h5" stroke="currentColor" strokeWidth="1.5" />
          <circle cx="12" cy="12" r="2.25" fill="currentColor" />
        </svg>
        <span
          className="text-[14px] sm:text-[15px] font-semibold tracking-tight text-ink-primary whitespace-nowrap truncate"
          style={{ fontFamily: 'var(--font-display)' }}
        >
          <span className="sm:hidden">NAQSH</span>
          <span className="hidden sm:inline">NAQSH Print Studio</span>
        </span>
      </div>

      <nav
        aria-label="Production workflow steps"
        className="hidden xl:flex items-center gap-2 text-xs text-ink-muted overflow-hidden"
      >
        {workflowSteps.map((step, index) => (
          <div key={step.id} className="flex items-center gap-2 shrink-0">
            {index > 0 && (
              <span aria-hidden="true" className="text-studio-border-strong">
                /
              </span>
            )}
            <span
              className={`whitespace-nowrap shrink-0 ${
                step.active ? 'text-accent font-medium' : 'text-ink-muted'
              }`}
              title={`${step.label} ready`}
            >
              {step.label}
            </span>
          </div>
        ))}
      </nav>

      <div className="flex items-center gap-2 shrink-0">
        <div className="flex items-center gap-1 pr-2 border-r border-studio-border">
          <button
            type="button"
            onClick={onUndo}
            disabled={!canUndo}
            aria-label="Undo selection change (Ctrl+Z)"
            title="Undo (Ctrl+Z)"
            className="h-8 w-8 rounded-md border border-transparent text-ink-secondary hover:text-ink-primary hover:bg-studio-hover disabled:opacity-35 disabled:cursor-not-allowed flex items-center justify-center transition-colors shrink-0 cursor-pointer"
          >
            <Undo2 className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={onRedo}
            disabled={!canRedo}
            aria-label="Redo selection change (Ctrl+Shift+Z)"
            title="Redo (Ctrl+Shift+Z)"
            className="h-8 w-8 rounded-md border border-transparent text-ink-secondary hover:text-ink-primary hover:bg-studio-hover disabled:opacity-35 disabled:cursor-not-allowed flex items-center justify-center transition-colors shrink-0 cursor-pointer"
          >
            <Redo2 className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={onResetSelections}
            disabled={!hasSelection}
            aria-label="Reset selections"
            title="Reset Crop & Polygon Selections"
            className="h-8 px-2.5 rounded-md border border-transparent text-xs font-medium text-ink-secondary hover:text-ink-primary hover:bg-studio-hover disabled:opacity-35 disabled:cursor-not-allowed flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Reset</span>
          </button>
        </div>

        <button
          type="button"
          onClick={onFocusConnection}
          className={`h-8 px-3 rounded-md border text-xs font-medium flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            isConnected && !isDegraded
              ? 'border-[#254434] bg-[#14231b] text-[#7ed9a6] hover:bg-[#192d22]'
              : isDegraded
                ? 'border-[#54401d] bg-[#241c0e] text-[#f2c97d] hover:bg-[#2d2312]'
                : isChecking
                  ? 'border-studio-border bg-studio-surface text-ink-secondary'
                  : 'border-[#512a36] bg-[#24141a] text-[#f092b4] hover:bg-[#2d1921]'
          }`}
          title="View on-device OpenCV.js engine status in the right panel"
        >
          {isChecking && <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />}
          {isConnected && !isDegraded && <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />}
          {(isDegraded || connection.status === 'offline') && (
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
          )}
          <span className="hidden md:inline">
            {isChecking
              ? 'Loading CV'
              : isDegraded
                ? 'CV Partial'
                : isConnected
                  ? 'On-Device CV'
                  : 'CV Error'}
          </span>
          {connection.status === 'connected' && (
            <span className="font-mono tabular-nums text-[11px] opacity-80 hidden lg:inline">
              {connection.latencyMs}ms
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={onRefreshHealth}
          disabled={isChecking}
          aria-label="Reinitialize browser OpenCV engine"
          title="Recheck browser OpenCV.js engine"
          className="h-8 w-8 rounded-md border border-studio-border bg-studio-surface text-ink-secondary hover:text-ink-primary hover:bg-studio-hover disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center transition-colors shrink-0 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isChecking ? 'animate-spin' : ''}`} />
        </button>

        {onToggleMobileInspector && (
          <button
            type="button"
            onClick={onToggleMobileInspector}
            aria-expanded={mobileInspectorOpen}
            aria-label="Toggle studio controls panel"
            className={`lg:hidden h-8 px-2.5 rounded-md border text-xs font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              mobileInspectorOpen
                ? 'border-accent/45 bg-accent-muted text-accent'
                : 'border-studio-border bg-studio-surface text-ink-primary hover:bg-studio-hover'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden min-[400px]:inline">Controls</span>
          </button>
        )}
      </div>
    </header>
  );
}
