import {
  Brush,
  Crop,
  Download,
  Eraser,
  Grid3X3,
  Hand,
  Maximize2,
  MousePointer2,
  Paintbrush,
  Pentagon,
  Pipette,
  Scan,
  Upload,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { ActiveCanvasTool } from '@/src/types/studio';

interface LeftToolbarProps {
  activeTool: ActiveCanvasTool;
  showGrid: boolean;
  hasImage: boolean;
  hasExtraction: boolean;
  onSelectTool: (tool: ActiveCanvasTool) => void;
  onOpenFilePicker: () => void;
  onOpenExport: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onFitView: () => void;
  onToggleGrid: () => void;
}

export function LeftToolbar({
  activeTool,
  showGrid,
  hasImage,
  hasExtraction,
  onSelectTool,
  onOpenFilePicker,
  onOpenExport,
  onZoomIn,
  onZoomOut,
  onFitView,
  onToggleGrid,
}: LeftToolbarProps) {
  const toolButtonClass = (isActive: boolean, disabled = false) =>
    `w-10 h-10 rounded-md flex items-center justify-center transition-colors border relative ${
      disabled
        ? 'text-ink-muted/40 border-transparent cursor-not-allowed'
        : isActive
          ? 'bg-accent-muted text-accent border-accent/40 cursor-pointer'
          : 'text-ink-secondary hover:text-ink-primary hover:bg-studio-hover border-transparent cursor-pointer'
    }`;

  return (
    <aside
      aria-label="Editing toolbar"
      className="w-12 sm:w-16 shrink-0 border-r border-studio-border bg-studio-panel flex flex-col items-center justify-between py-2 sm:py-3 select-none overflow-y-auto studio-scroll"
    >
      <div className="flex flex-col items-center gap-1">
        <button
          type="button"
          onClick={onOpenFilePicker}
          aria-label="Upload hoodie photo (U)"
          title="Upload JPG, PNG, or WebP (U)"
          className={toolButtonClass(false)}
        >
          <Upload className="w-[18px] h-[18px]" />
        </button>

        <div className="w-7 h-px bg-studio-border my-1" aria-hidden="true" />

        <button
          type="button"
          onClick={() => onSelectTool('select')}
          aria-pressed={activeTool === 'select'}
          aria-label="Select and adjust handles (V)"
          title="Select / Adjust (V)"
          className={toolButtonClass(activeTool === 'select')}
        >
          <MousePointer2 className="w-[17px] h-[17px]" />
        </button>

        <button
          type="button"
          onClick={() => onSelectTool('pan')}
          aria-pressed={activeTool === 'pan'}
          aria-label="Pan canvas (H or hold Space)"
          title="Pan Canvas (H / hold Space)"
          className={toolButtonClass(activeTool === 'pan')}
        >
          <Hand className="w-[17px] h-[17px]" />
        </button>

        <button
          type="button"
          onClick={() => onSelectTool('crop')}
          disabled={!hasImage}
          aria-disabled={!hasImage}
          aria-pressed={activeTool === 'crop'}
          aria-label={hasImage ? 'Rectangular crop selection (C)' : 'Upload an image to use Crop'}
          title={hasImage ? 'Rectangular Crop (C)' : 'Upload an image to use Crop'}
          className={toolButtonClass(activeTool === 'crop', !hasImage)}
        >
          <Crop className="w-[17px] h-[17px]" />
        </button>

        <button
          type="button"
          onClick={() => onSelectTool('polygon')}
          disabled={!hasImage}
          aria-disabled={!hasImage}
          aria-pressed={activeTool === 'polygon'}
          aria-label={hasImage ? 'Polygon selection (P)' : 'Upload an image to use Polygon'}
          title={hasImage ? 'Polygon Selection (P)' : 'Upload an image to use Polygon'}
          className={toolButtonClass(activeTool === 'polygon', !hasImage)}
        >
          <Pentagon className="w-[17px] h-[17px]" />
        </button>

        <div className="w-7 h-px bg-studio-border my-1" aria-hidden="true" />

        {/* Phase 3 sampling & GrabCut constraint brushes */}
        <button
          type="button"
          onClick={() => onSelectTool('sample_fg')}
          disabled={!hasImage}
          aria-disabled={!hasImage}
          aria-pressed={activeTool === 'sample_fg'}
          aria-label={
            hasImage ? 'Sample foreground artwork color (S)' : 'Upload an image to sample color'
          }
          title={
            hasImage ? 'Sample Foreground Color (S)' : 'Upload an image to sample artwork color'
          }
          className={toolButtonClass(activeTool === 'sample_fg', !hasImage)}
        >
          <Pipette className="w-[17px] h-[17px]" />
        </button>

        <button
          type="button"
          onClick={() => onSelectTool('sample_bg')}
          disabled={!hasImage}
          aria-disabled={!hasImage}
          aria-pressed={activeTool === 'sample_bg'}
          aria-label={
            hasImage ? 'Sample background color to exclude (B)' : 'Upload an image to exclude color'
          }
          title={
            hasImage ? 'Exclude Background Color (B)' : 'Upload an image to exclude background'
          }
          className={
            activeTool === 'sample_bg' && hasImage
              ? 'w-10 h-10 rounded-md flex items-center justify-center transition-colors border bg-[#332226] text-[#f2a1b4] border-[#f2a1b4]/45 cursor-pointer relative'
              : toolButtonClass(false, !hasImage)
          }
        >
          <Pipette className="w-[17px] h-[17px]" />
          <span
            aria-hidden="true"
            className="absolute bottom-1.5 right-1.5 w-2 h-0.5 rounded bg-current"
          />
        </button>

        <button
          type="button"
          onClick={() => onSelectTool('brush_fg')}
          disabled={!hasImage}
          aria-disabled={!hasImage}
          aria-pressed={activeTool === 'brush_fg'}
          aria-label={hasImage ? 'GrabCut foreground brush (F)' : 'Upload an image to paint foreground'}
          title={hasImage ? 'GrabCut Foreground Brush (F)' : 'Upload an image to paint foreground'}
          className={
            activeTool === 'brush_fg' && hasImage
              ? 'w-10 h-10 rounded-md flex items-center justify-center transition-colors border bg-[#163026] text-[#7ed9a6] border-[#7ed9a6]/45 cursor-pointer'
              : toolButtonClass(false, !hasImage)
          }
        >
          <Brush className="w-[17px] h-[17px]" />
        </button>

        <button
          type="button"
          onClick={() => onSelectTool('brush_bg')}
          disabled={!hasImage}
          aria-disabled={!hasImage}
          aria-pressed={activeTool === 'brush_bg'}
          aria-label={hasImage ? 'GrabCut background brush (E)' : 'Upload an image to paint background'}
          title={hasImage ? 'GrabCut Background Brush (E)' : 'Upload an image to paint background'}
          className={
            activeTool === 'brush_bg' && hasImage
              ? 'w-10 h-10 rounded-md flex items-center justify-center transition-colors border bg-[#3a1f28] text-[#f092b4] border-[#f092b4]/45 cursor-pointer'
              : toolButtonClass(false, !hasImage)
          }
        >
          <Eraser className="w-[17px] h-[17px]" />
        </button>

        <div className="w-7 h-px bg-studio-border my-1" aria-hidden="true" />

        {/* Phase 4 non-destructive mask refinement & perspective tools */}
        <button
          type="button"
          onClick={() => onSelectTool('mask_restore')}
          disabled={!hasExtraction}
          aria-disabled={!hasExtraction}
          aria-pressed={activeTool === 'mask_restore'}
          aria-label={
            hasExtraction
              ? 'Restore mask brush — paint back original pixels (R)'
              : 'Run extraction first to restore mask pixels'
          }
          title={
            hasExtraction
              ? 'Restore Mask Brush (R)'
              : 'Run extraction first to use Restore brush'
          }
          className={
            activeTool === 'mask_restore' && hasExtraction
              ? 'w-10 h-10 rounded-md flex items-center justify-center transition-colors border bg-[#163026] text-[#7ed9a6] border-[#7ed9a6]/45 cursor-pointer relative'
              : toolButtonClass(false, !hasExtraction)
          }
        >
          <Paintbrush className="w-[17px] h-[17px]" />
          <span
            aria-hidden="true"
            className="absolute bottom-1 right-1 text-[8px] font-bold leading-none text-[#7ed9a6]"
          >
            +
          </span>
        </button>

        <button
          type="button"
          onClick={() => onSelectTool('mask_erase')}
          disabled={!hasExtraction}
          aria-disabled={!hasExtraction}
          aria-pressed={activeTool === 'mask_erase'}
          aria-label={
            hasExtraction
              ? 'Erase mask brush — hide unwanted pixels (X)'
              : 'Run extraction first to erase mask pixels'
          }
          title={
            hasExtraction ? 'Erase Mask Brush (X)' : 'Run extraction first to use Erase brush'
          }
          className={
            activeTool === 'mask_erase' && hasExtraction
              ? 'w-10 h-10 rounded-md flex items-center justify-center transition-colors border bg-[#3a1f28] text-[#f092b4] border-[#f092b4]/45 cursor-pointer relative'
              : toolButtonClass(false, !hasExtraction)
          }
        >
          <Eraser className="w-[17px] h-[17px]" />
          <span
            aria-hidden="true"
            className="absolute bottom-1 right-1 text-[9px] font-bold leading-none text-[#f092b4]"
          >
            −
          </span>
        </button>

        <button
          type="button"
          onClick={() => onSelectTool('perspective')}
          disabled={!hasImage}
          aria-disabled={!hasImage}
          aria-pressed={activeTool === 'perspective'}
          aria-label={
            hasImage
              ? 'Perspective correction 4-corner handles (Q)'
              : 'Upload an image to adjust perspective'
          }
          title={hasImage ? 'Perspective Correction (Q)' : 'Upload an image to adjust perspective'}
          className={toolButtonClass(activeTool === 'perspective', !hasImage)}
        >
          <Scan className="w-[17px] h-[17px]" />
        </button>

        <div className="w-7 h-px bg-studio-border my-1" aria-hidden="true" />

        <button
          type="button"
          onClick={onOpenExport}
          disabled={!hasExtraction}
          aria-disabled={!hasExtraction}
          aria-label={
            hasExtraction
              ? 'Open print sizing & PNG export studio (Ctrl+E)'
              : 'Extract artwork first to export a print PNG'
          }
          title={
            hasExtraction
              ? 'Print Sizing & Export PNG'
              : 'Extract artwork first to export a print PNG'
          }
          className={
            hasExtraction
              ? 'w-10 h-10 rounded-md flex items-center justify-center transition-colors border border-accent/40 bg-accent-muted text-accent hover:bg-accent-muted/80 cursor-pointer'
              : 'w-10 h-10 rounded-md flex items-center justify-center text-ink-muted/35 cursor-not-allowed border border-transparent'
          }
        >
          <Download className="w-[17px] h-[17px]" />
        </button>
      </div>

      {/* Bottom canvas view utilities */}
      <div className="flex flex-col items-center gap-1 pt-2">
        <div className="w-7 h-px bg-studio-border mb-1" aria-hidden="true" />

        <button
          type="button"
          onClick={onZoomIn}
          aria-label="Zoom in (+)"
          title="Zoom In (+)"
          className="w-10 h-9 rounded-md flex items-center justify-center text-ink-secondary hover:text-ink-primary hover:bg-studio-hover transition-colors cursor-pointer"
        >
          <ZoomIn className="w-[16px] h-[16px]" />
        </button>

        <button
          type="button"
          onClick={onZoomOut}
          aria-label="Zoom out (-)"
          title="Zoom Out (-)"
          className="w-10 h-9 rounded-md flex items-center justify-center text-ink-secondary hover:text-ink-primary hover:bg-studio-hover transition-colors cursor-pointer"
        >
          <ZoomOut className="w-[16px] h-[16px]" />
        </button>

        <button
          type="button"
          onClick={onFitView}
          aria-label="Fit image to view (0)"
          title="Fit View (0)"
          className="w-10 h-9 rounded-md flex items-center justify-center text-ink-secondary hover:text-ink-primary hover:bg-studio-hover transition-colors cursor-pointer"
        >
          <Maximize2 className="w-[15px] h-[15px]" />
        </button>

        <button
          type="button"
          onClick={onToggleGrid}
          aria-pressed={showGrid}
          aria-label="Toggle studio grid (G)"
          title="Toggle Grid (G)"
          className={`w-10 h-9 rounded-md flex items-center justify-center transition-colors cursor-pointer ${
            showGrid
              ? 'bg-studio-surface text-accent border border-studio-border-strong'
              : 'text-ink-secondary hover:text-ink-primary hover:bg-studio-hover border border-transparent'
          }`}
        >
          <Grid3X3 className="w-[16px] h-[16px]" />
        </button>
      </div>
    </aside>
  );
}
