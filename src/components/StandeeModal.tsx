import React from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { Printer, X } from 'lucide-react';

interface Props {
  open: boolean;
  onClose: () => void;
}

export const StandeeModal: React.FC<Props> = ({ open, onClose }) => {
  if (!open) return null;

  const guestUrl = `${window.location.origin}${import.meta.env.BASE_URL}?mode=guest`;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 overflow-y-auto">
      <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl border border-[#E4E0D8]">
        <div className="flex items-center justify-between no-print">
          <h3 className="text-base font-bold text-[#1A1917]">現場候位 QR Code 立牌</h3>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-[#68645D] hover:bg-[#EFECE6]"
            aria-label="關閉"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="mt-4 rounded-2xl border-2 border-[#24211E] bg-[#F8F7F4] p-6 text-center">
          <p className="text-sm font-semibold text-[#C2410C]">現場候位掃碼</p>
          <h4 className="mt-2 text-xl font-bold text-[#1A1917] leading-snug text-balance">
            目前需等幾組／多久？
          </h4>
          <p className="mt-2 text-base font-semibold text-[#24211E] leading-relaxed">
            👉 掃碼直接看即時進度
            <br />
            <span className="text-sm font-medium text-[#68645D]">（免下載、看完再決定要不要排）</span>
          </p>

          <div className="mt-5 inline-flex rounded-2xl bg-white p-4 border border-[#E4E0D8] shadow-sm">
            <QRCodeSVG value={guestUrl} size={200} level="M" />
          </div>

          <p className="mt-4 text-xs text-[#68645D] break-all font-mono-num">{guestUrl}</p>
        </div>

        <div className="mt-5 flex gap-3 no-print">
          <button
            type="button"
            onClick={() => window.print()}
            className="flex-1 min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl bg-[#24211E] text-white text-sm font-semibold hover:bg-[#38332E]"
          >
            <Printer className="w-4 h-4" />
            <span>列印立牌</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[48px] px-5 rounded-xl border border-[#D6D1C7] text-sm font-semibold text-[#1A1917] hover:bg-[#EFECE6]"
          >
            關閉
          </button>
        </div>
      </div>
    </div>
  );
};
