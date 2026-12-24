import React, { useState } from 'react';
import { ShieldCheck } from 'lucide-react';

const LOGO_SRC = '/src/assets/images/hamari_dukkan_logo_1797792632522.jpg';

interface BrandMarkProps {
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

export const BrandMark: React.FC<BrandMarkProps> = ({ size = 'md', className = '' }) => {
  const [imgFailed, setImgFailed] = useState(false);

  const dims =
    size === 'sm' ? 'w-9 h-9 rounded-xl' : size === 'lg' ? 'w-14 h-14 rounded-2xl' : 'w-10 h-10 rounded-xl';

  if (imgFailed) {
    return (
      <div
        className={`${dims} bg-brand text-white flex items-center justify-center shrink-0 ${className}`}
        aria-label="Hamari Dukkan tax compliance emblem"
      >
        <ShieldCheck className={size === 'lg' ? 'w-7 h-7' : 'w-5 h-5'} />
      </div>
    );
  }

  return (
    <img
      src={LOGO_SRC}
      alt="Hamari Dukkan — Tax compliant vendor logo"
      referrerPolicy="no-referrer"
      onError={() => setImgFailed(true)}
      className={`${dims} object-cover bg-white border border-border-hair shrink-0 ${className}`}
    />
  );
};
