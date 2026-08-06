import React from 'react';

interface MusicSearchToastProps {
  isVisible: boolean;
  stage: 'searching' | 'selecting' | 'downloading' | 'complete';
  message?: string;
}

const MusicSearchToast: React.FC<MusicSearchToastProps> = ({
  isVisible,
  stage,
  message
}) => {
  if (!isVisible) return null;

  const getStageIcon = () => {
    switch (stage) {
      case 'searching':
        return (
          <svg className="animate-spin h-5 w-5 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
          </svg>
        );
      case 'selecting':
        return (
          <svg className="h-5 w-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9.663 17h4.673M12 3v1m6.364 1.636l-.707.707M21 12h-1M4 12H3m3.343-5.657l-.707-.707m2.828 9.9a5 5 0 117.072 0l-.548.547A3.374 3.374 0 0014 18.469V19a2 2 0 11-4 0v-.531c0-.895-.356-1.754-.988-2.386l-.548-.547z" />
          </svg>
        );
      case 'downloading':
        return (
          <svg className="h-5 w-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M9 19l3 3m0 0l3-3m-3 3V10" />
          </svg>
        );
      case 'complete':
        return (
          <svg className="h-5 w-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
        );
      default:
        return null;
    }
  };

  const getStageMessage = () => {
    if (message) return message;
    switch (stage) {
      case 'searching':
        return '正在搜索音乐...';
      case 'selecting':
        return 'AI选择最佳音频...';
      case 'downloading':
        return '下载音频文件...';
      case 'complete':
        return '音乐搜索完成！';
      default:
        return '';
    }
  };

  const getStageColor = () => {
    switch (stage) {
      case 'searching':
        return 'bg-gradient-to-r from-blue-500 to-indigo-500';
      case 'selecting':
        return 'bg-gradient-to-r from-purple-500 to-pink-500';
      case 'downloading':
        return 'bg-gradient-to-r from-green-500 to-emerald-500';
      case 'complete':
        return 'bg-gradient-to-r from-rose-500 to-orange-500';
      default:
        return 'bg-gray-500';
    }
  };

  return (
    <div className="fixed bottom-6 right-6 z-50 toast-enter">
      <div className={`${getStageColor()} text-white px-6 py-4 rounded-2xl shadow-2xl backdrop-blur-sm border border-white/20 min-w-[280px] transform transition-all duration-500 hover:scale-105`}>
        <div className="flex items-center gap-4">
          <div className="flex-shrink-0">
            {getStageIcon()}
          </div>
          <div className="flex-1">
            <p className="font-semibold text-base">{getStageMessage()}</p>
            {stage !== 'complete' && (
              <div className="mt-2 h-1 bg-white/20 rounded-full overflow-hidden">
                <div className="h-full bg-white/60 rounded-full animate-pulse" style={{ width: '60%' }}></div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default MusicSearchToast;