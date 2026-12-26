import React, { useState } from 'react';
import { Download, KeyRound, LogOut, Repeat, ShieldCheck } from 'lucide-react';
import { Shop } from '../types/domain';
import { hashMpin, isValidMpinFormat } from '../lib/crypto';
import { CreateShopInput } from '../lib/firestoreService';
import { useLanguage } from '../lib/i18n';
import { ShopOnboardingForm } from './ShopOnboardingForm';
import { useToast } from './ToastProvider';

interface ProfileSettingsViewProps {
  shop: Shop;
  existingShops?: Shop[];
  isAnonymous?: boolean;
  userEmail?: string | null;
  onUpdateProfile: (data: Omit<CreateShopInput, 'vendorId' | 'mpin'>) => Promise<void>;
  onChangeMpin: (newMpin: string) => Promise<void>;
  onLinkGoogle?: () => Promise<void>;
  onDownloadBackup?: () => void;
  onSwitchShop: () => void;
  onSignOut: () => Promise<void>;
}

export const ProfileSettingsView: React.FC<ProfileSettingsViewProps> = ({
  shop,
  existingShops = [],
  isAnonymous = false,
  userEmail = null,
  onUpdateProfile,
  onChangeMpin,
  onLinkGoogle,
  onDownloadBackup,
  onSwitchShop,
  onSignOut,
}) => {
  const { t, lang, setLang } = useLanguage();
  const { showToast } = useToast();

  const [currentMpin, setCurrentMpin] = useState('');
  const [newMpin, setNewMpin] = useState('');
  const [confirmMpin, setConfirmMpin] = useState('');
  const [mpinErr, setMpinErr] = useState('');
  const [savingMpin, setSavingMpin] = useState(false);
  const [linkingGoogle, setLinkingGoogle] = useState(false);

  const handleProfileSubmit = async (data: CreateShopInput) => {
    const { vendorId: _v, mpin: _m, ...rest } = data;
    await onUpdateProfile(rest);
    showToast(
      lang === 'hi' ? 'दुकान विवरण अपडेट हो गया।' : 'Shopkeeper details saved.',
      'success',
    );
  };

  const handleMpinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setMpinErr('');

    if (!isValidMpinFormat(currentMpin)) {
      setMpinErr('Enter your current 4-digit MPIN (default is 0000).');
      return;
    }
    if (!isValidMpinFormat(newMpin)) {
      setMpinErr('New MPIN must be exactly 4 digits.');
      return;
    }
    if (newMpin !== confirmMpin) {
      setMpinErr('New MPIN and confirmation do not match.');
      return;
    }

    setSavingMpin(true);
    try {
      const currentHash = await hashMpin(shop.id, currentMpin);
      if (currentHash !== shop.mpinHash) {
        setMpinErr('Current MPIN is incorrect.');
        return;
      }
      await onChangeMpin(newMpin);
      setCurrentMpin('');
      setNewMpin('');
      setConfirmMpin('');
      showToast(lang === 'hi' ? 'MPIN अपडेट हो गया।' : 'MPIN updated successfully.', 'success');
    } finally {
      setSavingMpin(false);
    }
  };

  return (
    <div className="space-y-6 max-w-3xl">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl sm:text-[28px] font-bold text-ink tracking-tight">
            {t('settings_title')}
          </h1>
          <p className="text-xs text-ink-muted mt-0.5">
            Vendor ID <span className="font-mono font-semibold text-ink">{shop.vendorId}</span>
            {userEmail ? ` · ${userEmail}` : ''}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onSwitchShop}
            className="h-10 px-4 rounded-xl bg-surface border border-border-hair text-xs font-semibold text-ink hover:bg-surface-subtle inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <Repeat className="w-3.5 h-3.5" />
            {t('switch_shop')}
          </button>
          {!isAnonymous && (
            <button
              type="button"
              onClick={onSignOut}
              className="h-10 px-4 rounded-xl bg-surface border border-border-hair text-xs font-semibold text-danger hover:bg-danger-soft inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <LogOut className="w-3.5 h-3.5" />
              {t('sign_out')}
            </button>
          )}
        </div>
      </div>

      {/* Optional Google Backup for Direct Sessions */}
      {isAnonymous && onLinkGoogle && (
        <div className="bg-surface border border-border-hair rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-0.5">
            <p className="text-sm font-bold text-ink">
              {lang === 'hi'
                ? 'दूसरे फोन के लिए Google बैकअप जोड़ें (वैकल्पिक)'
                : 'Link Google for multi-device backup (optional)'}
            </p>
            <p className="text-xs text-ink-muted">
              {lang === 'hi'
                ? 'आपकी दुकान अभी इसी डिवाइस पर सुरक्षित है। Google जोड़ने पर किसी भी डिवाइस से खोल सकेंगे।'
                : 'Your shop works directly on this device. Link Google anytime to restore it on another phone or computer.'}
            </p>
          </div>
          <button
            type="button"
            disabled={linkingGoogle}
            onClick={async () => {
              setLinkingGoogle(true);
              try {
                await onLinkGoogle();
              } finally {
                setLinkingGoogle(false);
              }
            }}
            className="h-11 px-4 rounded-xl bg-brand text-white text-xs font-semibold hover:bg-brand-hover disabled:opacity-60 inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0"
          >
            {linkingGoogle
              ? lang === 'hi' ? 'जुड़ रहा है...' : 'Linking...'
              : lang === 'hi' ? 'Google से जोड़ें' : 'Link Google'}
          </button>
        </div>
      )}

      {/* App Language Switch */}
      <div className="bg-surface border border-border-hair rounded-2xl p-5 flex items-center justify-between gap-4">
        <div>
          <p className="text-sm font-bold text-ink">Language / भाषा</p>
          <p className="text-xs text-ink-muted mt-0.5">
            {lang === 'hi' ? 'अपनी पसंदीदा भाषा चुनें' : 'Choose your preferred display language'}
          </p>
        </div>
        <div className="flex items-center p-1 rounded-xl bg-surface-subtle gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setLang('en')}
            className={`h-9 px-3.5 rounded-lg text-xs font-semibold transition-colors ${
              lang === 'en' ? 'bg-surface text-ink shadow-sm' : 'text-ink-muted'
            }`}
          >
            English
          </button>
          <button
            type="button"
            onClick={() => setLang('hi')}
            className={`h-9 px-3.5 rounded-lg text-xs font-semibold transition-colors ${
              lang === 'hi' ? 'bg-surface text-ink shadow-sm' : 'text-ink-muted'
            }`}
          >
            हिंदी
          </button>
        </div>
      </div>

      {/* Shop Details */}
      <div className="bg-surface border border-border-hair rounded-2xl p-5 sm:p-6">
        <ShopOnboardingForm
          mode="edit"
          initialShop={shop}
          existingShops={existingShops}
          onSubmit={handleProfileSubmit}
        />
      </div>

      {/* Full 6-Year Record Backup (Sec 36 CGST Act) */}
      {onDownloadBackup && (
        <div className="bg-surface border border-border-hair rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-0.5">
            <p className="text-sm font-bold text-ink">
              {lang === 'hi' ? 'पूरा डेटा बैकअप डाउनलोड करें' : 'Download Full Shop Backup'}
            </p>
            <p className="text-xs text-ink-muted">
              {lang === 'hi'
                ? 'सभी बिल, स्टॉक, भुगतान, CA मिलान व ऑडिट लॉग (GST नियम Sec 36: 6 साल तक सुरक्षित रखें)।'
                : 'Saves all bills, stock, payments, GST reconciliations & audit trail (Sec 36: keep for 6 years).'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              onDownloadBackup();
              showToast(
                lang === 'hi' ? 'पूरा JSON बैकअप डाउनलोड हो गया।' : 'Full shop backup JSON downloaded.',
                'success',
              );
            }}
            className="h-11 px-4 rounded-xl bg-canvas border border-border-hair text-xs font-semibold text-ink hover:bg-surface-subtle inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0"
          >
            <Download className="w-4 h-4 text-brand" />
            {lang === 'hi' ? 'बैकअप (JSON)' : 'Backup (JSON)'}
          </button>
        </div>
      )}

      {/* Change MPIN */}
      <div className="bg-surface border border-border-hair rounded-2xl p-5 sm:p-6 space-y-4">
        <div className="flex items-start gap-3">
          <KeyRound className="w-5 h-5 text-brand mt-0.5 shrink-0" />
          <div>
            <h2 className="font-display text-lg font-bold text-ink">{t('change_mpin_title')}</h2>
            <p className="text-xs text-ink-muted mt-0.5 inline-flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-brand shrink-0" />
              {shop.isDefaultMpin
                ? 'Currently using default MPIN (0000).'
                : 'Stored securely as a salted SHA-256 hash.'}
            </p>
          </div>
        </div>

        <form onSubmit={handleMpinSubmit} className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="block text-xs font-semibold text-ink mb-1">{t('current_mpin')}</label>
            <input
              type="password"
              inputMode="numeric"
              maxLength={4}
              value={currentMpin}
              onChange={(e) => setCurrentMpin(e.target.value.replace(/\D/g, '').slice(0, 4))}
              placeholder="0000"
              className="w-full h-11 px-3.5 rounded-xl bg-surface border border-border-hair font-mono text-center tracking-[0.4em] text-base text-ink"
              required
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-ink mb-1">{t('new_mpin')}</label>
            <input
              type="password"
              inputMode="numeric"
              maxLength={4}
              value={newMpin}
              onChange={(e) => setNewMpin(e.target.value.replace(/\D/g, '').slice(0, 4))}
              placeholder="••••"
              className="w-full h-11 px-3.5 rounded-xl bg-surface border border-border-hair font-mono text-center tracking-[0.4em] text-base text-ink"
              required
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-ink mb-1">{t('confirm_mpin')}</label>
            <input
              type="password"
              inputMode="numeric"
              maxLength={4}
              value={confirmMpin}
              onChange={(e) => setConfirmMpin(e.target.value.replace(/\D/g, '').slice(0, 4))}
              placeholder="••••"
              className="w-full h-11 px-3.5 rounded-xl bg-surface border border-border-hair font-mono text-center tracking-[0.4em] text-base text-ink"
              required
            />
          </div>

          {mpinErr && (
            <p className="sm:col-span-3 text-xs font-medium text-danger">{mpinErr}</p>
          )}

          <div className="sm:col-span-3">
            <button
              type="submit"
              disabled={savingMpin}
              className="h-11 px-5 rounded-xl bg-brand text-white text-xs font-semibold hover:bg-brand-hover disabled:opacity-50"
            >
              {savingMpin ? t('saving') : t('update_mpin')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
