import { useMemo } from 'react';
import { encodeQrMatrix } from '../api/accountSyncCore';

/** Crisp offline SVG QR code with a 4-module white quiet zone for reliable TV/phone scanning. */
export function AccountQr({ value, size = 184, label }: { value: string; size?: number; label?: string }) {
  const qr = useMemo(() => {
    try {
      const grid = encodeQrMatrix(value);
      const n = grid.length;
      const quiet = 4;
      const total = n + quiet * 2;
      const parts: string[] = [];
      for (let r = 0; r < n; r++) {
        let c = 0;
        while (c < n) {
          if (!grid[r][c]) { c++; continue; }
          const start = c;
          while (c < n && grid[r][c]) c++;
          parts.push(`M${start + quiet} ${r + quiet}h${c - start}v1h-${c - start}z`);
        }
      }
      return { total, d: parts.join('') };
    } catch {
      return null;
    }
  }, [value]);

  if (!qr) return null;
  return (
    <div className="acct-qr-frame" style={{ width: size, height: size }}>
      <svg
        viewBox={`0 0 ${qr.total} ${qr.total}`}
        width={size}
        height={size}
        role="img"
        aria-label={label || 'QR'}
        shapeRendering="crispEdges"
      >
        <rect width={qr.total} height={qr.total} fill="#ffffff" />
        <path d={qr.d} fill="#0b0b0f" />
      </svg>
    </div>
  );
}
