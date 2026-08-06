import React from 'react';

type State = { error: Error | null };

export default class AppErrorBoundary extends React.Component<React.PropsWithChildren<object>, State> {
  declare props: React.PropsWithChildren<object>;
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('SoftLanding interface failed:', error, info);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <main className="mx-auto mt-16 max-w-xl rounded-3xl border border-rose-100 bg-white p-8 text-stone-700 shadow-xl">
        <h1 className="text-2xl font-bold">页面组件未能加载</h1>
        <p className="mt-3 leading-relaxed text-stone-500">硬件采集数据没有因此被发送。请先尝试重新加载页面；若问题持续，请检查浏览器控制台和本地服务。</p>
        <pre className="mt-5 max-h-40 overflow-auto rounded-xl bg-stone-100 p-4 text-xs text-rose-700">{this.state.error.message}</pre>
        <button type="button" onClick={() => window.location.reload()} className="mt-5 rounded-full bg-rose-500 px-5 py-2 font-bold text-white">重新加载</button>
      </main>
    );
  }
}
