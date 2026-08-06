import React, { useState } from 'react';

interface WelcomeScreenProps {
  onStart: (name: string) => void;
  language: 'en' | 'zh';
  setLanguage: (lang: 'en' | 'zh') => void;
  initialName: string;
}

const WelcomeScreen: React.FC<WelcomeScreenProps> = ({ onStart, language, setLanguage, initialName }) => {
  const [name, setName] = useState(initialName === "Guest" ? "" : initialName);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (name.trim()) {
      onStart(name.trim());
    } else {
        onStart("Guest");
    }
  };

  const txt = {
    en: {
      welcome: "Welcome to Stress Relief",
      enterName: "Please enter your name to begin",
      placeholder: "Your Name",
      start: "Start Journey",
      guest: "Continue as Guest"
    },
    zh: {
      welcome: "欢迎来到压力舒缓系统",
      enterName: "请输入您的名字以开始",
      placeholder: "您的名字",
      start: "开始旅程",
      guest: "以访客身份继续"
    }
  };

  const t = txt[language];

  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-gradient-to-br from-rose-50 to-orange-50 font-sans selection:bg-rose-200 selection:text-rose-900 px-4 relative">

      {/* Language Switcher - Absolute Top Right */}
      <div className="absolute top-6 right-6">
        <div className="flex bg-white/50 rounded-xl p-1.5 border border-white/60 shadow-sm backdrop-blur-sm">
            <button
                onClick={() => setLanguage('en')}
                className={`px-4 py-1.5 text-sm font-bold rounded-lg transition-all ${language === 'en' ? 'bg-white text-stone-800 shadow-sm ring-1 ring-stone-100' : 'text-stone-400 hover:text-stone-600'}`}
            >
                EN
            </button>
            <button
                onClick={() => setLanguage('zh')}
                className={`px-4 py-1.5 text-sm font-bold rounded-lg transition-all ${language === 'zh' ? 'bg-white text-stone-800 shadow-sm ring-1 ring-stone-100' : 'text-stone-400 hover:text-stone-600'}`}
            >
                中
            </button>
        </div>
      </div>

      <div className="w-full max-w-md bg-white/70 backdrop-blur-xl rounded-[2.5rem] shadow-[0_8px_32px_rgba(255,255,255,0.5)] border border-white/60 p-10 transform transition-all hover:scale-[1.01] duration-500">

        <div className="flex flex-col items-center mb-10">
            <div className="w-20 h-20 rounded-3xl bg-gradient-to-br from-rose-400 to-orange-400 flex items-center justify-center shadow-lg shadow-rose-200/50 mb-6 transform -rotate-6">
              <span className="font-extrabold text-white text-4xl">S</span>
            </div>
            <h1 className="text-3xl font-bold text-stone-800 text-center tracking-tight leading-tight">
                {t.welcome}
            </h1>
        </div>

        <form onSubmit={handleSubmit} className="space-y-6">
          <div className="space-y-2">
            <label className="block text-sm font-bold text-stone-500 uppercase tracking-wide ml-1">
                {t.enterName}
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t.placeholder}
              className="w-full bg-white/60 border border-stone-200/80 rounded-2xl px-6 py-4 text-lg text-stone-700 placeholder-stone-400 focus:ring-4 focus:ring-rose-100 focus:border-rose-300 focus:outline-none transition-all shadow-sm"
              autoFocus
            />
          </div>

          <button
            type="submit"
            disabled={!name.trim()}
            className={`w-full py-4 rounded-2xl font-bold text-lg text-white shadow-xl shadow-rose-200/50 transition-all transform hover:-translate-y-1 active:scale-[0.98] ${
                !name.trim()
                  ? 'bg-stone-300 cursor-not-allowed'
                  : 'bg-gradient-to-r from-rose-500 to-orange-500 hover:from-rose-400 hover:to-orange-400'
              }`}
          >
            {t.start}
          </button>

          <div className="text-center">
               <button
                type="button"
                onClick={() => onStart("Guest")}
                className="text-stone-400 text-sm font-semibold hover:text-stone-600 transition-colors"
               >
                   {t.guest}
               </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default WelcomeScreen;
