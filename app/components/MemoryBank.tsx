
import React, { useState, useEffect } from 'react';
import { Language } from '../types';
import { getTexts } from '../utils/translations';

interface MemoryBankProps {
  preferences: string;
  language: Language;
  hasNewMemory: boolean;
  onOpen: () => void;
}

const MemoryBank: React.FC<MemoryBankProps> = ({ preferences, language, hasNewMemory, onOpen }) => {
  const [isOpen, setIsOpen] = useState(false);
  const [animateNote, setAnimateNote] = useState(false);
  const txt = getTexts(language);

  useEffect(() => {
    if (hasNewMemory) {
      setAnimateNote(true);
      const timer = setTimeout(() => {
        setAnimateNote(false);
      }, 2000); // Match animation duration
      return () => clearTimeout(timer);
    }
  }, [hasNewMemory]);

  const handleToggle = () => {
    setIsOpen(!isOpen);
    if (!isOpen) {
      onOpen(); // Clears the notification badge
    }
  };

  // --- Simple Markdown Renderer ---
  const renderMarkdown = (text: string) => {
    if (!text) return null;

    // Split text into lines
    const lines = text.split('\n');
    const renderedElements: React.ReactNode[] = [];

    lines.forEach((line, index) => {
        const trimmed = line.trim();

        if (!trimmed) {
            renderedElements.push(<div key={`br-${index}`} className="h-3" />);
            return;
        }

        // Parse Inline Styles (Bold)
        const parseInline = (str: string) => {
            const parts = str.split(/(\*\*.*?\*\*)/g);
            return parts.map((part, i) => {
                if (part.startsWith('**') && part.endsWith('**')) {
                    return (
                        <span key={i} className="font-bold text-amber-700 bg-amber-50 px-1 rounded mx-0.5">
                            {part.slice(2, -2)}
                        </span>
                    );
                }
                return <span key={i}>{part}</span>;
            });
        };

        // Bullet Points
        if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
            renderedElements.push(
                <div key={`li-${index}`} className="flex items-start gap-2 mb-1 pl-2">
                    <span className="text-amber-400 mt-1.5 min-w-[6px]">•</span>
                    <p className="text-sm text-stone-600 leading-relaxed flex-1">
                        {parseInline(trimmed.substring(2))}
                    </p>
                </div>
            );
        }
        // Headers (Simple support for ## or ###)
        else if (trimmed.startsWith('#')) {
             const level = trimmed.match(/^#+/)?.[0].length || 0;
             const content = trimmed.replace(/^#+\s*/, '');
             renderedElements.push(
                <h4 key={`h-${index}`} className={`font-bold text-stone-800 mt-4 mb-2 border-b border-amber-100 pb-1 ${level === 1 ? 'text-lg' : 'text-sm'}`}>
                    {parseInline(content)}
                </h4>
             );
        }
        // Normal Paragraph
        else {
             renderedElements.push(
                <p key={`p-${index}`} className="text-sm text-stone-600 leading-relaxed mb-2">
                    {parseInline(trimmed)}
                </p>
             );
        }
    });

    return <div>{renderedElements}</div>;
  };
  // --------------------------------

  const styleInjection = (
    <style>{`
      @keyframes absorb-note {
        0% {
          opacity: 0;
          transform: translate(-10px, -60px) scale(0.8) rotate(-10deg);
        }
        30% {
          opacity: 1;
          transform: translate(0px, -30px) scale(1) rotate(0deg);
        }
        70% {
            opacity: 1;
            transform: translate(0px, 0px) scale(0.6);
        }
        100% {
          opacity: 0;
          transform: translate(10px, 20px) scale(0.1);
        }
      }
      .animate-absorb {
        animation: absorb-note 1.8s ease-in-out forwards;
      }
      @keyframes vault-pulse {
        0% { box-shadow: 0 0 0 0 rgba(245, 158, 11, 0.4); }
        70% { box-shadow: 0 0 0 15px rgba(245, 158, 11, 0); }
        100% { box-shadow: 0 0 0 0 rgba(245, 158, 11, 0); }
      }
      .animate-vault-pulse {
        animation: vault-pulse 2s infinite;
      }
    `}</style>
  );

  return (
    <div className="fixed bottom-10 right-10 z-50 flex flex-col items-end overflow-visible pointer-events-none">
      {styleInjection}

      {/* Expanded Memory Vault Panel - Pointer events auto to allow interaction when open */}
      <div
        className={`
            mb-4 w-80 md:w-96 bg-white/95 backdrop-blur-2xl p-6 rounded-[2rem] border border-amber-100/50 shadow-2xl shadow-amber-900/10
            transition-all duration-500 origin-bottom-right transform pointer-events-auto
            ${isOpen ? 'scale-100 opacity-100 translate-y-0' : 'scale-75 opacity-0 translate-y-10 pointer-events-none absolute bottom-0 right-0'}
        `}
      >
         <div className="flex justify-between items-start mb-4 border-b border-amber-50 pb-3">
             <div>
                <h4 className="text-lg font-bold text-stone-800 flex items-center gap-2">
                    <span className="text-amber-500">
                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19.428 15.428a2 2 0 00-1.022-.547l-2.384-.477a6 6 0 00-3.86.517l-.318.158a6 6 0 01-3.86.517L6.05 15.21a2 2 0 00-1.806.547M8 4h8l-1 1v5.172a2 2 0 00.586 1.414l5 5c1.26 1.26.367 3.414-1.415 3.414H4.828c-1.782 0-2.674-2.154-1.414-3.414l5-5A2 2 0 009 10.172V5L8 4z" /></svg>
                    </span>
                    {txt.memTitle}
                </h4>
                <p className="text-xs text-stone-400 mt-1 font-medium">{txt.memDesc}</p>
             </div>
             <button onClick={() => setIsOpen(false)} className="text-stone-300 hover:text-stone-500 transition-colors">
                <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
             </button>
         </div>

         <div className="bg-white/40 rounded-2xl p-2 min-h-[100px] max-h-[400px] overflow-y-auto scrollbar-hide">
            {preferences ? (
                <div className="w-full">
                    {renderMarkdown(preferences)}
                </div>
            ) : (
                <div className="flex flex-col items-center justify-center h-32 text-stone-400 gap-2">
                     <svg className="w-8 h-8 opacity-20" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9.663 17h4.673M12 3v1m6.364 1.636l-.707.707M21 12h-1M4 12H3m3.343-5.657l-.707-.707m2.828 9.9a5 5 0 117.072 0l-.548.547A3.374 3.374 0 0014 18.469V19a2 2 0 11-4 0v-.531c0-.895-.356-1.754-.988-2.386l-.548-.547z" /></svg>
                     <p className="text-xs text-center">{txt.memEmpty}</p>
                </div>
            )}
         </div>
      </div>

      {/* Animated Note Element (The "Memory" entering the vault) */}
      {animateNote && (
        <div key={Date.now()} className="absolute bottom-[30px] right-[20px] pointer-events-none z-[60] animate-absorb">
            <div className="bg-gradient-to-br from-amber-100 to-amber-50 text-amber-700 px-4 py-3 rounded-xl shadow-xl border border-amber-200 flex items-center gap-3 transform rotate-2">
                <div className="p-1 bg-amber-200 rounded-full">
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" /></svg>
                </div>
                <div className="flex flex-col">
                    <span className="text-xs font-bold uppercase tracking-wider">{txt.memNew}</span>
                    <div className="h-1 w-12 bg-amber-300/50 rounded-full mt-1"></div>
                </div>
            </div>
        </div>
      )}

      {/* Main Trigger Button */}
      <button
        onClick={handleToggle}
        className={`
            relative w-16 h-16 rounded-full flex items-center justify-center text-white shadow-lg transition-all duration-300 z-50 pointer-events-auto
            ${isOpen ? 'bg-stone-800 rotate-90' : 'bg-gradient-to-br from-amber-400 to-orange-500 hover:scale-110 hover:shadow-orange-300/50'}
            ${hasNewMemory && !isOpen ? 'animate-vault-pulse' : ''}
        `}
      >
        {/* Inner Brain/Chip Icon */}
        <svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            {isOpen ? (
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            ) : (
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19.428 15.428a2 2 0 00-1.022-.547l-2.384-.477a6 6 0 00-3.86.517l-.318.158a6 6 0 01-3.86.517L6.05 15.21a2 2 0 00-1.806.547M8 4h8l-1 1v5.172a2 2 0 00.586 1.414l5 5c1.26 1.26.367 3.414-1.415 3.414H4.828c-1.782 0-2.674-2.154-1.414-3.414l5-5A2 2 0 009 10.172V5L8 4z" />
            )}
        </svg>

        {/* Notification Dot */}
        {hasNewMemory && !isOpen && (
             <span className="absolute top-0 right-0 w-4 h-4 bg-rose-500 border-2 border-white rounded-full animate-bounce"></span>
        )}
      </button>

    </div>
  );
};

export default MemoryBank;
