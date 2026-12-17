import type { SourceLanguage } from '@/lib/analysis';

type LanguageIconProps = {
  language: SourceLanguage;
  fileName?: string;
  className?: string;
};

type IconVariant =
  | 'typescript'
  | 'react-ts'
  | 'react-js'
  | 'javascript'
  | 'rust'
  | 'python'
  | 'go'
  | 'java'
  | 'c'
  | 'cpp'
  | 'csharp'
  | 'php';

function resolveVariant(language: SourceLanguage, fileName?: string): IconVariant {
  const lower = fileName?.toLowerCase() ?? '';
  if (language === 'typescript' && lower.endsWith('.tsx')) return 'react-ts';
  if (language === 'javascript' && lower.endsWith('.jsx')) return 'react-js';
  if (language === 'cpp' && (lower.endsWith('.c') || lower.endsWith('.h'))) return 'c';
  return language;
}

/**
 * Renders a crisp 16x16 vector emblem for each indexed programming language
 * (plus React for .tsx/.jsx and C for .c/.h) with zero external asset fetches.
 */
export function LanguageIcon({
  language,
  fileName,
  className = 'h-3.5 w-3.5 shrink-0',
}: LanguageIconProps) {
  const variant = resolveVariant(language, fileName);

  switch (variant) {
    case 'typescript':
      return (
        <svg className={className} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <rect x="1" y="1" width="14" height="14" rx="2.2" fill="#3178C6" />
          <path d="M4.2 7.2H8.4V8.35H6.95V12.8H5.65V8.35H4.2V7.2Z" fill="#FFFFFF" />
          <path
            d="M12.65 8.55C12.35 8.28 11.88 8.1 11.4 8.1C10.8 8.1 10.48 8.33 10.48 8.68C10.48 9.05 10.82 9.2 11.55 9.42C12.55 9.72 13.15 10.15 13.15 11.1C13.15 12.18 12.28 12.92 10.95 12.92C10.12 12.92 9.42 12.66 8.95 12.22L9.55 11.24C9.92 11.58 10.42 11.82 10.96 11.82C11.55 11.82 11.9 11.58 11.9 11.2C11.9 10.82 11.58 10.62 10.85 10.4C9.88 10.12 9.24 9.7 9.24 8.76C9.24 7.72 10.06 7.05 11.34 7.05C12.06 7.05 12.68 7.24 13.18 7.62L12.65 8.55Z"
            fill="#FFFFFF"
          />
        </svg>
      );

    case 'react-ts':
    case 'react-js': {
      const stroke = variant === 'react-ts' ? '#38BDF8' : '#61DAFB';
      return (
        <svg className={className} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="8" r="1.45" fill={stroke} />
          <ellipse cx="8" cy="8" rx="6.4" ry="2.45" stroke={stroke} strokeWidth="1.15" />
          <ellipse
            cx="8"
            cy="8"
            rx="6.4"
            ry="2.45"
            stroke={stroke}
            strokeWidth="1.15"
            transform="rotate(60 8 8)"
          />
          <ellipse
            cx="8"
            cy="8"
            rx="6.4"
            ry="2.45"
            stroke={stroke}
            strokeWidth="1.15"
            transform="rotate(120 8 8)"
          />
        </svg>
      );
    }

    case 'javascript':
      return (
        <svg className={className} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <rect x="1" y="1" width="14" height="14" rx="2.2" fill="#F7DF1E" />
          <path
            d="M7.85 7.2H6.55V11.05C6.55 11.6 6.3 11.86 5.84 11.86C5.46 11.86 5.18 11.65 4.98 11.32L4 11.98C4.35 12.58 5.02 12.95 5.88 12.95C7.12 12.95 7.85 12.28 7.85 11.02V7.2Z"
            fill="#1A1A1A"
          />
          <path
            d="M12.7 8.55C12.4 8.28 11.95 8.1 11.48 8.1C10.9 8.1 10.58 8.33 10.58 8.68C10.58 9.05 10.92 9.2 11.65 9.42C12.62 9.72 13.22 10.15 13.22 11.1C13.22 12.18 12.35 12.92 11.04 12.92C10.22 12.92 9.52 12.66 9.05 12.22L9.65 11.24C10.02 11.58 10.52 11.82 11.05 11.82C11.62 11.82 11.98 11.58 11.98 11.2C11.98 10.82 11.65 10.62 10.94 10.4C9.98 10.12 9.34 9.7 9.34 8.76C9.34 7.72 10.15 7.05 11.42 7.05C12.12 7.05 12.74 7.24 13.22 7.62L12.7 8.55Z"
            fill="#1A1A1A"
          />
        </svg>
      );

    case 'rust':
      return (
        <svg className={className} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle
            cx="8"
            cy="8"
            r="5.3"
            stroke="#E46B3C"
            strokeWidth="1.5"
            strokeDasharray="1.9 1.1"
          />
          <circle cx="8" cy="8" r="4.1" fill="#1F1815" stroke="#DEA584" strokeWidth="0.9" />
          <path
            d="M5.6 10.8V5.2H8.45C9.55 5.2 10.25 5.8 10.25 6.72C10.25 7.45 9.8 7.98 9.05 8.15L10.45 10.8H9.02L7.8 8.35H6.85V10.8H5.6ZM6.85 7.35H8.22C8.72 7.35 9.02 7.12 9.02 6.72C9.02 6.32 8.72 6.1 8.22 6.1H6.85V7.35Z"
            fill="#F4C095"
          />
        </svg>
      );

    case 'python':
      return (
        <svg className={className} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          {/* Blue upper snake */}
          <path
            d="M7.9 1.4C4.95 1.4 5.15 2.68 5.15 2.68V4.05H8.05V4.5H4.05C4.05 4.5 1.8 4.25 1.8 7.45C1.8 10.65 3.65 10.52 3.65 10.52H4.75V9.02C4.75 9.02 4.7 7.22 6.52 7.22H9.35C9.35 7.22 10.95 7.25 10.95 5.68V2.98C10.95 2.98 11.2 1.4 7.9 1.4ZM6.45 2.3C6.78 2.3 7.05 2.57 7.05 2.9C7.05 3.23 6.78 3.5 6.45 3.5C6.12 3.5 5.85 3.23 5.85 2.9C5.85 2.57 6.12 2.3 6.45 2.3Z"
            fill="#3776AB"
          />
          {/* Yellow lower snake */}
          <path
            d="M8.1 14.6C11.05 14.6 10.85 13.32 10.85 13.32V11.95H7.95V11.5H11.95C11.95 11.5 14.2 11.75 14.2 8.55C14.2 5.35 12.35 5.48 12.35 5.48H11.25V6.98C11.25 6.98 11.3 8.78 9.48 8.78H6.65C6.65 8.78 5.05 8.75 5.05 10.32V13.02C5.05 13.02 4.8 14.6 8.1 14.6ZM9.55 13.7C9.22 13.7 8.95 13.43 8.95 13.1C8.95 12.77 9.22 12.5 9.55 12.5C9.88 12.5 10.15 12.77 10.15 13.1C10.15 13.43 9.88 13.7 9.55 13.7Z"
            fill="#FFD43B"
          />
        </svg>
      );

    case 'go':
      return (
        <svg className={className} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="M1 6.2H3.6M1.6 8H3.4M1.2 9.8H3.2"
            stroke="#00ADD8"
            strokeWidth="1.15"
            strokeLinecap="round"
          />
          <path
            d="M8.7 5.5C7.15 5.5 5.8 6.55 5.5 8.05C5.2 9.55 6.15 10.6 7.7 10.6C8.75 10.6 9.55 10.12 9.95 9.2L10.35 7.55H7.85L7.6 8.65H8.85C8.65 9.18 8.22 9.45 7.68 9.45C6.9 9.45 6.58 8.88 6.75 8.05C6.92 7.22 7.52 6.65 8.32 6.65C8.82 6.65 9.18 6.85 9.38 7.15L10.4 6.42C10.02 5.82 9.42 5.5 8.7 5.5Z"
            fill="#00ADD8"
          />
          <path
            d="M13.05 5.5C11.55 5.5 10.42 6.55 10.12 8.05C9.82 9.55 10.65 10.6 12.15 10.6C13.65 10.6 14.78 9.55 15.08 8.05C15.38 6.55 14.55 5.5 13.05 5.5ZM12.32 9.45C11.58 9.45 11.25 8.88 11.4 8.05C11.55 7.22 12.12 6.65 12.88 6.65C13.62 6.65 13.95 7.22 13.8 8.05C13.65 8.88 13.08 9.45 12.32 9.45Z"
            fill="#00ADD8"
          />
        </svg>
      );

    case 'java':
      return (
        <svg className={className} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="M6.8 5.8C6.2 4.9 7.8 4.1 7.2 2.8C6.9 2.2 7.5 1.7 7.8 1.4M9.4 5.6C8.9 4.8 10.3 4.2 9.8 3.1"
            stroke="#EA2D2E"
            strokeWidth="1.2"
            strokeLinecap="round"
          />
          <path
            d="M3.4 7.1H11.1V9.5C11.1 11.1 9.75 12.2 7.25 12.2C4.75 12.2 3.4 11.1 3.4 9.5V7.1Z"
            stroke="#5382A1"
            strokeWidth="1.25"
            fill="#5382A1"
            fillOpacity="0.18"
          />
          <path
            d="M11.1 7.8H12.2C12.95 7.8 13.45 8.3 13.45 9C13.45 9.7 12.95 10.2 12.2 10.2H11.1"
            stroke="#5382A1"
            strokeWidth="1.2"
            strokeLinecap="round"
          />
          <path
            d="M2.6 13.7C4.8 14.3 9.7 14.3 12.1 13.7"
            stroke="#EA2D2E"
            strokeWidth="1.25"
            strokeLinecap="round"
          />
        </svg>
      );

    case 'c':
      return (
        <svg className={className} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M8 1.2L13.9 4.6V11.4L8 14.8L2.1 11.4V4.6L8 1.2Z" fill="#00599C" />
          <path
            d="M11.1 6.2C10.55 5.25 9.55 4.65 8.3 4.65C6.35 4.65 4.95 6.08 4.95 8C4.95 9.92 6.35 11.35 8.3 11.35C9.55 11.35 10.55 10.75 11.1 9.8L9.65 8.98C9.35 9.48 8.88 9.82 8.28 9.82C7.25 9.82 6.62 9.05 6.62 8C6.62 6.95 7.25 6.18 8.28 6.18C8.88 6.18 9.35 6.52 9.65 7.02L11.1 6.2Z"
            fill="#FFFFFF"
          />
        </svg>
      );

    case 'cpp':
      return (
        <svg className={className} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M8 1.2L13.9 4.6V11.4L8 14.8L2.1 11.4V4.6L8 1.2Z" fill="#00599C" />
          <path
            d="M9.6 6.35C9.15 5.55 8.32 5.05 7.28 5.05C5.62 5.05 4.45 6.28 4.45 8C4.45 9.72 5.62 10.95 7.28 10.95C8.32 10.95 9.15 10.45 9.6 9.65L8.4 8.95C8.15 9.38 7.75 9.65 7.26 9.65C6.42 9.65 5.88 8.98 5.88 8C5.88 7.02 6.42 6.35 7.26 6.35C7.75 6.35 8.15 6.62 8.4 7.05L9.6 6.35Z"
            fill="#FFFFFF"
          />
          <path
            d="M10.2 7.1V8.9M9.3 8H11.1M12.4 7.1V8.9M11.5 8H13.3"
            stroke="#FFFFFF"
            strokeWidth="1.05"
            strokeLinecap="round"
          />
        </svg>
      );

    case 'csharp':
      return (
        <svg className={className} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M8 1.2L13.9 4.6V11.4L8 14.8L2.1 11.4V4.6L8 1.2Z" fill="#68217A" />
          <path
            d="M9.35 6.35C8.92 5.55 8.12 5.05 7.12 5.05C5.48 5.05 4.35 6.28 4.35 8C4.35 9.72 5.48 10.95 7.12 10.95C8.12 10.95 8.92 10.45 9.35 9.65L8.18 8.95C7.92 9.38 7.55 9.65 7.1 9.65C6.28 9.65 5.75 8.98 5.75 8C5.75 7.02 6.28 6.35 7.1 6.35C7.55 6.35 7.92 6.62 8.18 7.05L9.35 6.35Z"
            fill="#FFFFFF"
          />
          <path
            d="M10.65 6.5L10.15 9.5M12.3 6.5L11.8 9.5M9.6 7.45H12.85M9.4 8.6H12.65"
            stroke="#FFFFFF"
            strokeWidth="0.95"
            strokeLinecap="round"
          />
        </svg>
      );

    case 'php':
      return (
        <svg className={className} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <ellipse cx="8" cy="8" rx="7.2" ry="4.5" fill="#777BB4" />
          <path
            d="M3.15 9.85L3.8 6.45H5.2C5.85 6.45 6.2 6.82 6.08 7.45C5.95 8.12 5.48 8.5 4.78 8.5H4.15L3.9 9.85H3.15ZM4.3 7.85H4.78C5.08 7.85 5.26 7.7 5.32 7.42C5.36 7.18 5.22 7.05 4.92 7.05H4.45L4.3 7.85Z"
            fill="#FFFFFF"
          />
          <path
            d="M6.45 9.85L7.1 5.6H7.85L7.6 7.05C7.85 6.72 8.2 6.45 8.62 6.45C9.15 6.45 9.45 6.82 9.32 7.48L8.88 9.85H8.12L8.52 7.65C8.58 7.32 8.45 7.15 8.18 7.15C7.88 7.15 7.62 7.38 7.52 7.8L7.18 9.85H6.45Z"
            fill="#FFFFFF"
          />
          <path
            d="M9.65 9.85L10.3 6.45H11.7C12.35 6.45 12.7 6.82 12.58 7.45C12.45 8.12 11.98 8.5 11.28 8.5H10.65L10.4 9.85H9.65ZM10.8 7.85H11.28C11.58 7.85 11.76 7.7 11.82 7.42C11.86 7.18 11.72 7.05 11.42 7.05H10.95L10.8 7.85Z"
            fill="#FFFFFF"
          />
        </svg>
      );
  }
}
