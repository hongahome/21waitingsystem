import React from 'react';

interface State {
  hasError: boolean;
  errorMsg: string;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, errorMsg: '' };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, errorMsg: error.message || '發生未預期錯誤' };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-[#F8F7F4] p-6">
          <div className="w-full max-w-md rounded-2xl bg-white border border-[#E4E0D8] p-6 shadow-sm">
            <h2 className="text-lg font-bold text-[#1A1917]">系統連線或權限異常</h2>
            <p className="mt-2 text-sm text-[#68645D] break-words">{this.state.errorMsg}</p>
            <button
              onClick={() => window.location.reload()}
              className="mt-5 w-full min-h-[48px] rounded-xl bg-[#24211E] text-white font-semibold text-sm hover:bg-[#38332E] transition"
            >
              重新整理頁面
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
