import logger from '../utils/logger';
import { svgToPngBuffer } from './svgRaster';
import { renderFlowBoardJsonToSvg } from './flowSvgRender';

/** @deprecated use renderFlowBoardJsonToSvg — kept for existing imports/tests */
export function flowBoardJsonToSvg(raw: string | null | undefined): string | null {
  return renderFlowBoardJsonToSvg(raw);
}

export async function renderFlowPng(
  boardJson: string | null | undefined
): Promise<Buffer | null> {
  const svg = renderFlowBoardJsonToSvg(boardJson);
  if (!svg) return null;
  try {
    const png = await svgToPngBuffer(svg, { width: 1280, background: '#0a0e13' });
    if (!png) {
      logger.warn('Flow SVG→PNG failed');
      return null;
    }
    return png;
  } catch (error) {
    logger.warn('Flow PNG render failed', {
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}
