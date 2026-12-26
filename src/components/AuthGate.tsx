import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Cloud,
  KeyRound,
  Lock,
  LogOut,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { Shop } from '../types/domain';
import { hashMpin, isValidMpinFormat } from '../lib/crypto';
import {
  findDuplicateShopByGstin,
  getDuplicateShopGstins,
  normalizeGstinKey,
} from '../lib/duplicates';
import { CreateShopInput } from '../lib/firestoreService';
import { BrandMark } from './BrandMark';
import { ConfirmDialog } from './ConfirmDialog';
import { ShopOnboardingForm } from './ShopOnboardingForm';
import { useLanguage } from '../lib/i18n';

const HERO_IMG = '/src/assets/images/vendor_login_hero_1797792636402.jpg';

interface AuthGateProps {
  authReady: boolean;
  userEmail: string | null;
  isSignedIn: boolean;
  isAnonymous: boolean;
  anonSetupRequired: boolean;
  shops: Shop[];
  loadingShops: boolean;
  authError: string;
  onGoogleSignIn: () => Promise<void>;
  onLinkGoogle: () => Promise<void>;
  onRetryDirectSession: () => Promise<void>;
  onSignOut: () => Promise<void>;
  onCreateShop: (data: CreateShopInput) => Promise<Shop>;
  onDeleteShop: (shop: Shop) => Promise<void>;
  onUnlockShop: (shop: Shop) => void;
}

export const AuthGate: React.FC<AuthGateProps> = ({
  authReady,
  userEmail,
  isSignedIn,
  isAnonymous,
  anonSetupRequired,
  shops,
  loadingShops,
  authError,
  onGoogleSignIn,
  onLinkGoogle,
  onRetryDirectSession,
  onSignOut,
  onCreateShop,
  onDeleteShop,
  onUnlockShop,
}) => {
  const { lang, setLang, t } = useLanguage();
  const [signingIn, setSigningIn] = useState(false);
  const [linkingGoogle, setLinkingGoogle] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [showOnboarding, setShowOnboarding] = useState(false);
  const [selectedVendorId, setSelectedVendorId] = useState('');
  const [mpin, setMpin] = useState('');
  const [mpinError, setMpinError] = useState('');
  const [checkingMpin, setCheckingMpin] = useState(false);
  const [heroImgFailed, setHeroImgFailed] = useState(false);
  const [pendingDeleteShop, setPendingDeleteShop] = useState<Shop | null>(null);
  const [deletingShop, setDeletingShop] = useState(false);
  const [failedAttempts, setFailedAttempts] = useState(0);
  const [lockUntil, setLockUntil] = useState(0);
  const mpinInputRef = useRef<HTMLInputElement>(null);

  const duplicateGstins = useMemo(() => getDuplicateShopGstins(shops), [shops]);
  const activeVendorId = selectedVendorId || (shops.length > 0 ? shops[0].vendorId : '');
  const matchedShop = shops.find((s) => s.vendorId === activeVendorId.trim().toUpperCase());

  const handleGoogleClick = async () => {
    setSigningIn(true);
    try {
      await onGoogleSignIn();
    } finally {
      setSigningIn(false);
    }
  };

  const handleLinkGoogleClick = async () => {
    setLinkingGoogle(true);
    try {
      await onLinkGoogle();
    } finally {
      setLinkingGoogle(false);
    }
  };

  const handleRetryClick = async () => {
    setRetrying(true);
    try {
      await onRetryDirectSession();
    } finally {
      setRetrying(false);
    }
  };

  const handleMpinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setMpinError('');

    const now = Date.now();
    if (lockUntil > now) {
      const waitSec = Math.ceil((lockUntil - now) / 1000);
      setMpinError(
        lang === 'hi'
          ? `बहुत ज़्यादा गलत प्रयास। कृपया ${waitSec} सेकंड बाद कोशिश करें।`
          : `Too many wrong attempts. Please wait ${waitSec}s and try again.`,
      );
      return;
    }

    const cleanId = activeVendorId.trim().toUpperCase();
    const targetShop = shops.find((s) => s.vendorId === cleanId);
    if (!targetShop) {
      setMpinError('Vendor ID not found on this device. Select a shop or register a new one.');
      return;
    }
    if (!isValidMpinFormat(mpin)) {
      setMpinError('Enter a 4-digit MPIN (default is 0000).');
      return;
    }

    setCheckingMpin(true);
    try {
      const hashed = await hashMpin(targetShop.id, mpin);
      if (hashed !== targetShop.mpinHash) {
        const nextFails = failedAttempts + 1;
        if (nextFails >= 5) {
          setFailedAttempts(0);
          setLockUntil(Date.now() + 30_000);
          setMpin('');
          setMpinError(
            lang === 'hi'
              ? '5 बार गलत MPIN डाला गया। कृपया 30 सेकंड बाद दोबारा कोशिश करें।'
              : '5 incorrect attempts. Locked for 30 seconds before retrying.',
          );
        } else {
          setFailedAttempts(nextFails);
          setMpinError(
            lang === 'hi'
              ? `गलत MPIN (${5 - nextFails} प्रयास शेष)।`
              : `Incorrect MPIN (${5 - nextFails} attempts left).`,
          );
        }
        return;
      }
      setFailedAttempts(0);
      setLockUntil(0);
      setMpin('');
      onUnlockShop(targetShop);
    } finally {
      setCheckingMpin(false);
    }
  };

  const handleCreateSubmit = async (data: CreateShopInput) => {
    const duplicate = shops.some((s) => s.vendorId === data.vendorId);
    if (duplicate) {
      throw new Error(`Vendor ID "${data.vendorId}" is already registered on this device.`);
    }
    const dupGstin = findDuplicateShopByGstin(shops, data.gstin);
    if (dupGstin) {
      throw new Error(
        `GSTIN "${data.gstin}" is already registered under "${dupGstin.shopName}" (${dupGstin.vendorId}).`,
      );
    }
    const created = await onCreateShop(data);
    setShowOnboarding(false);
    setSelectedVendorId(created.vendorId);
    onUnlockShop(created);
  };

  const handleConfirmDeleteShop = async () => {
    if (!pendingDeleteShop) return;
    setDeletingShop(true);
    try {
      await onDeleteShop(pendingDeleteShop);
      if (selectedVendorId === pendingDeleteShop.vendorId) {
        setSelectedVendorId('');
      }
      setPendingDeleteShop(null);
    } catch (err) {
      setMpinError(err instanceof Error ? err.message : 'Could not delete shop.');
    } finally {
      setDeletingShop(false);
    }
  };

  return (
    <div className="min-h-screen bg-canvas flex flex-col lg:grid lg:grid-cols-12 items-stretch">
      {/* Editorial Brand Showcase Column */}
      <div className="lg:col-span-6 relative bg-[#0B3B2C] text-white overflow-hidden min-h-[210px] sm:min-h-[260px] lg:min-h-screen flex flex-col justify-between p-6 sm:p-10 lg:p-14">
        {!heroImgFailed && (
          <img
            src={HERO_IMG}
            alt="Modern Indian neighbourhood retail counter managed with digital ledger"
            referrerPolicy="no-referrer"
            onError={() => setHeroImgFailed(true)}
            className="absolute inset-0 w-full h-full object-cover opacity-55"
          />
        )}
        <div
          className="absolute inset-0 bg-gradient-to-t from-[#082B20] via-[#0B3B2C]/70 to-[#0B3B2C]/45"
          aria-hidden="true"
        />

        <div className="relative z-10 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <BrandMark size="md" className="border-white/20" />
            <span className="font-display text-xl font-bold tracking-tight whitespace-nowrap">
              Hamari Dukkan
            </span>
          </div>
          <div className="flex items-center p-0.5 rounded-lg bg-white/15 border border-white/20 text-xs font-semibold shrink-0">
            <button
              type="button"
              onClick={() => setLang('en')}
              className={`px-2.5 h-8 rounded-md transition-colors whitespace-nowrap ${
                lang === 'en' ? 'bg-white text-ink' : 'text-white/85 hover:text-white'
              }`}
            >
              EN
            </button>
            <button
              type="button"
              onClick={() => setLang('hi')}
              className={`px-2.5 h-8 rounded-md transition-colors whitespace-nowrap ${
                lang === 'hi' ? 'bg-white text-ink' : 'text-white/85 hover:text-white'
              }`}
            >
              हिंदी
            </button>
          </div>
        </div>

        <div className="relative z-10 max-w-xl pt-10 lg:pt-0 space-y-8">
          <div>
            <h1 className="font-display text-3xl sm:text-4xl lg:text-[46px] font-bold leading-[1.12] tracking-tight [text-wrap:balance]">
              {t('hero_headline')}
            </h1>
            <p className="text-sm sm:text-base text-white/85 mt-3.5 leading-relaxed max-w-lg">
              {t('hero_sub')}
            </p>
          </div>

          <div className="hidden sm:grid grid-cols-3 gap-5 pt-6 border-t border-white/20">
            <div>
              <p className="text-sm font-semibold text-white">
                {lang === 'hi' ? 'बिल स्कैनिंग' : 'Bill Scanning'}
              </p>
              <p className="text-xs text-white/75 mt-1 leading-relaxed">
                {lang === 'hi'
                  ? 'फोटो या PDF से तुरंत GST बिल एंट्री'
                  : 'Photo or PDF to GST-ready invoice entry'}
              </p>
            </div>
            <div>
              <p className="text-sm font-semibold text-white">
                {lang === 'hi' ? 'GST मिलान' : 'GSTR-2B Match'}
              </p>
              <p className="text-xs text-white/75 mt-1 leading-relaxed">
                {lang === 'hi'
                  ? 'सुरक्षित ITC, जोखिम अलर्ट व CA रिपोर्ट'
                  : 'Safe ITC tracking, risk alerts & CA exports'}
              </p>
            </div>
            <div>
              <p className="text-sm font-semibold text-white">
                {lang === 'hi' ? 'स्टॉक व उधार' : 'Stock & Udhaar'}
              </p>
              <p className="text-xs text-white/75 mt-1 leading-relaxed">
                {lang === 'hi'
                  ? 'रीऑर्डर अलर्ट, इतिहास व व्हाट्सऐप फॉलो-अप'
                  : 'Reorder alerts, history & WhatsApp follow-ups'}
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Direct Shopkeeper Onboarding / MPIN Login Column */}
      <div className="lg:col-span-6 flex items-center justify-center p-5 sm:p-8 lg:p-14">
        <div className="w-full max-w-lg">
          {!authReady || (isSignedIn && loadingShops) ? (
            <div className="bg-surface border border-border-hair rounded-2xl p-8 text-center">
              <div className="w-10 h-10 rounded-full border-2 border-brand/25 border-t-brand animate-spin mx-auto mb-4" />
              <p className="text-sm font-medium text-ink-muted">
                {lang === 'hi' ? 'हमारी दुकान खुल रही है...' : 'Opening Hamari Dukkan...'}
              </p>
            </div>
          ) : !isSignedIn ? (
            <div className="bg-surface border border-border-hair rounded-2xl p-6 sm:p-8 space-y-5">
              <div className="flex items-center gap-3">
                <BrandMark size="lg" />
                <div>
                  <h2 className="font-display text-2xl font-bold text-ink tracking-tight">
                    {lang === 'hi' ? 'दुकान शुरू करें' : 'Start Your Shop'}
                  </h2>
                  <p className="text-xs text-ink-muted mt-0.5">
                    {lang === 'hi'
                      ? 'बिना Google लॉगिन के सीधे दुकान बनाने के लिए एक सेटिंग चालू करें'
                      : 'Finish a quick setup step to start directly without Google login'}
                  </p>
                </div>
              </div>

              {authError && (
                <div
                  role="alert"
                  className="p-3.5 rounded-xl bg-warn-soft text-warn text-xs font-medium border border-warn/25 leading-relaxed"
                >
                  {authError}
                </div>
              )}

              {anonSetupRequired && (
                <ol className="text-xs text-ink-muted space-y-1.5 list-decimal pl-4 border-y border-border-hair py-4">
                  <li>
                    {lang === 'hi'
                      ? 'Firebase Console खोलें → Authentication → Sign-in method'
                      : 'Open Firebase Console → Authentication → Sign-in method'}
                  </li>
                  <li>
                    {lang === 'hi'
                      ? 'Anonymous विकल्प को Enable करके Save करें'
                      : 'Select Anonymous, toggle Enable, and click Save'}
                  </li>
                  <li>
                    {lang === 'hi'
                      ? 'फिर नीचे "फिर से शुरू करें" बटन दबाएँ'
                      : 'Then click "Start Directly" below'}
                  </li>
                </ol>
              )}

              <button
                type="button"
                onClick={handleRetryClick}
                disabled={retrying}
                className="w-full h-12 rounded-xl bg-brand text-white text-sm font-semibold hover:bg-brand-hover disabled:opacity-60 transition-colors flex items-center justify-center gap-2"
              >
                <RefreshCw className={`w-4 h-4 ${retrying ? 'animate-spin' : ''}`} />
                {retrying
                  ? lang === 'hi' ? 'शुरू हो रहा है...' : 'Starting...'
                  : lang === 'hi' ? 'फिर से शुरू करें' : 'Start Directly'}
              </button>

              <div className="pt-2 text-center">
                <button
                  type="button"
                  onClick={handleGoogleClick}
                  disabled={signingIn}
                  className="text-xs font-semibold text-ink-muted hover:text-brand transition-colors disabled:opacity-60"
                >
                  {signingIn
                    ? t('opening_signin')
                    : lang === 'hi'
                      ? 'पहले से Google से दुकान जुड़ी है? लॉगिन करें'
                      : 'Already saved shops with Google? Sign in'}
                </button>
              </div>
            </div>
          ) : showOnboarding || shops.length === 0 ? (
            <div className="bg-surface border border-border-hair rounded-2xl p-6 sm:p-8">
              <div className="flex items-center justify-between gap-2 pb-4 mb-5 border-b border-border-hair">
                <div className="flex items-center gap-2 min-w-0">
                  <BrandMark size="sm" />
                  <span className="text-xs text-ink-muted truncate">
                    {isAnonymous
                      ? lang === 'hi'
                        ? 'डायरेक्ट सेटअप · Google लॉगिन की ज़रूरत नहीं'
                        : 'Direct setup · No Google login needed'
                      : userEmail}
                  </span>
                </div>
                {isAnonymous ? (
                  <button
                    type="button"
                    onClick={handleGoogleClick}
                    disabled={signingIn}
                    className="text-xs font-semibold text-brand hover:text-brand-hover inline-flex items-center gap-1 whitespace-nowrap shrink-0 min-h-[36px] px-2"
                  >
                    <Cloud className="w-3.5 h-3.5" />
                    {lang === 'hi' ? 'Google से पुरानी दुकान खोलें' : 'Use Google'}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={onSignOut}
                    className="text-xs font-medium text-ink-muted hover:text-ink inline-flex items-center gap-1 whitespace-nowrap shrink-0 min-h-[36px] px-2"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    {t('sign_out')}
                  </button>
                )}
              </div>

              {authError && (
                <div
                  role="alert"
                  className="mb-4 p-3 rounded-xl bg-danger-soft text-danger text-xs font-medium border border-danger/20"
                >
                  {authError}
                </div>
              )}

              {isAnonymous && shops.length === 0 && (
                <div className="mb-5 p-3.5 rounded-xl bg-surface-subtle border border-border-hair flex items-center justify-between gap-3">
                  <p className="text-xs text-ink-muted leading-snug">
                    {lang === 'hi'
                      ? 'पहले से बनी दुकानें Google खाते में सुरक्षित हैं।'
                      : 'Shops created earlier are saved under your Google account.'}
                  </p>
                  <button
                    type="button"
                    onClick={handleGoogleClick}
                    disabled={signingIn}
                    className="h-8 px-3 rounded-lg bg-surface border border-border-hair text-xs font-semibold text-brand hover:bg-brand-soft whitespace-nowrap shrink-0"
                  >
                    {lang === 'hi' ? 'दुकानें खोलें' : 'Load Shops'}
                  </button>
                </div>
              )}

              <ShopOnboardingForm
                mode="create"
                existingVendorIds={shops.map((s) => s.vendorId)}
                existingShops={shops}
                onDeleteShop={onDeleteShop}
                onCancel={shops.length > 0 ? () => setShowOnboarding(false) : undefined}
                onSubmit={handleCreateSubmit}
              />
            </div>
          ) : (
            <div className="bg-surface border border-border-hair rounded-2xl p-6 sm:p-8 space-y-6">
              <div className="flex items-center justify-between gap-3 pb-4 border-b border-border-hair">
                <div className="flex items-center gap-2.5 min-w-0">
                  <BrandMark size="sm" />
                  <div className="min-w-0">
                    <h2 className="font-display text-lg font-bold text-ink leading-tight">
                      {lang === 'hi' ? 'दुकानदार लॉगिन' : 'Shopkeeper Login'}
                    </h2>
                    <p className="text-xs text-ink-muted truncate">
                      {isAnonymous
                        ? lang === 'hi' ? 'डायरेक्ट दुकान सेशन' : 'Direct shop session'
                        : userEmail}
                    </p>
                  </div>
                </div>
                {isAnonymous ? (
                  <button
                    type="button"
                    onClick={handleLinkGoogleClick}
                    disabled={linkingGoogle}
                    className="text-xs font-semibold text-brand hover:text-brand-hover inline-flex items-center gap-1 whitespace-nowrap shrink-0 min-h-[40px] px-2"
                  >
                    <Cloud className="w-3.5 h-3.5" />
                    {linkingGoogle
                      ? lang === 'hi' ? 'जुड़ रहा है...' : 'Linking...'
                      : lang === 'hi' ? 'Google बैकअप' : 'Backup'}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={onSignOut}
                    className="text-xs font-medium text-ink-muted hover:text-ink inline-flex items-center gap-1 whitespace-nowrap shrink-0 min-h-[40px] px-2"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    {t('sign_out')}
                  </button>
                )}
              </div>

              {authError && (
                <div
                  role="alert"
                  className="p-3 rounded-xl bg-danger-soft text-danger text-xs font-medium border border-danger/20"
                >
                  {authError}
                </div>
              )}

              {duplicateGstins.size > 0 && (
                <div
                  role="alert"
                  className="p-3.5 rounded-xl bg-danger-soft border border-danger/25 text-danger text-xs font-medium flex items-start gap-2"
                >
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>
                    Duplicate GSTIN detected ({Array.from(duplicateGstins).join(', ')}). Use the
                    delete icon next to the extra shopkeeper entry to remove it.
                  </span>
                </div>
              )}

              <form onSubmit={handleMpinSubmit} className="space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-ink mb-2">
                    {lang === 'hi' ? 'दुकान चुनें' : 'Select Shopkeeper'}
                  </label>
                  <div className="space-y-2 max-h-56 overflow-y-auto pr-0.5">
                    {shops.map((shop) => {
                      const active = shop.vendorId === activeVendorId;
                      const isDupGstin = duplicateGstins.has(normalizeGstinKey(shop.gstin));
                      return (
                        <div key={shop.id} className="flex items-stretch gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedVendorId(shop.vendorId);
                              setMpinError('');
                              setMpin('');
                              mpinInputRef.current?.focus();
                            }}
                            className={`flex-1 min-w-0 text-left px-3.5 py-3 rounded-xl border transition-colors min-h-[56px] flex items-center justify-between gap-3 ${
                              active
                                ? 'bg-brand-soft border-brand text-ink'
                                : isDupGstin
                                  ? 'bg-danger-soft/40 border-danger/40 text-ink hover:bg-danger-soft/60'
                                  : 'bg-surface border-border-hair text-ink hover:bg-surface-subtle'
                            }`}
                          >
                            <div className="min-w-0">
                              <p className="text-sm font-semibold truncate">{shop.shopName}</p>
                              <p className="text-xs text-ink-muted truncate">
                                {shop.ownerName ? `${shop.ownerName} · ` : ''}
                                <span className="font-mono">{shop.vendorId}</span>
                                {isDupGstin && (
                                  <span className="ml-1.5 text-danger font-semibold">
                                    · Dup GSTIN
                                  </span>
                                )}
                              </p>
                            </div>
                            {shop.isDefaultMpin ? (
                              <span className="text-[11px] font-medium text-warn whitespace-nowrap shrink-0">
                                PIN 0000
                              </span>
                            ) : (
                              <span className="text-[11px] font-medium text-brand inline-flex items-center gap-1 whitespace-nowrap shrink-0">
                                <Lock className="w-3 h-3" />
                                MPIN
                              </span>
                            )}
                          </button>
                          {isDupGstin && (
                            <button
                              type="button"
                              aria-label={`Delete duplicate shop ${shop.shopName}`}
                              title="Delete duplicate shop"
                              onClick={() => setPendingDeleteShop(shop)}
                              className="w-11 rounded-xl border border-danger/30 bg-surface text-danger hover:bg-danger-soft flex items-center justify-center shrink-0"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-ink mb-1.5">
                    {lang === 'hi' ? 'या Vendor ID लिखें' : 'Or Enter Vendor ID'}
                  </label>
                  <input
                    type="text"
                    value={activeVendorId}
                    onChange={(e) => {
                      setSelectedVendorId(e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, ''));
                      setMpinError('');
                    }}
                    placeholder="SHARMA01"
                    maxLength={32}
                    className="w-full h-11 px-3.5 rounded-xl bg-surface border border-border-hair font-mono text-sm text-ink focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="text-xs font-semibold text-ink flex items-center gap-1.5">
                      <KeyRound className="w-3.5 h-3.5 text-brand" />
                      {lang === 'hi' ? '4 अंकों का MPIN' : '4-Digit MPIN'}
                    </label>
                    {matchedShop?.isDefaultMpin && (
                      <span className="text-xs text-ink-muted">
                        Default: <span className="font-mono font-semibold text-ink">0000</span>
                      </span>
                    )}
                  </div>
                  <input
                    ref={mpinInputRef}
                    type="password"
                    inputMode="numeric"
                    pattern="[0-9]{4}"
                    maxLength={4}
                    value={mpin}
                    onChange={(e) => {
                      setMpin(e.target.value.replace(/\D/g, '').slice(0, 4));
                      setMpinError('');
                    }}
                    placeholder="••••"
                    className="w-full h-12 px-4 rounded-xl bg-surface border border-border-hair font-mono text-xl tracking-[0.6em] text-center text-ink focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand"
                    required
                  />
                </div>

                {mpinError && (
                  <div
                    role="alert"
                    className="p-3 rounded-xl bg-danger-soft text-danger text-xs font-medium"
                  >
                    {mpinError}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={checkingMpin || mpin.length !== 4}
                  className="w-full h-12 rounded-xl bg-brand text-white text-sm font-semibold hover:bg-brand-hover disabled:opacity-50 transition-colors flex items-center justify-center gap-2"
                >
                  {checkingMpin
                    ? lang === 'hi' ? 'खुल रहा है...' : 'Unlocking...'
                    : lang === 'hi' ? 'दुकान खाता खोलें' : 'Open Shop Ledger'}
                  <ArrowRight className="w-4 h-4" />
                </button>
              </form>

              <button
                type="button"
                onClick={() => setShowOnboarding(true)}
                className="w-full h-11 rounded-xl border border-border-hair bg-canvas text-ink text-sm font-semibold hover:bg-surface-subtle transition-colors flex items-center justify-center gap-2"
              >
                <Plus className="w-4 h-4" />
                {lang === 'hi' ? 'नई दुकान रजिस्टर करें' : 'Register Another Shopkeeper'}
              </button>

              {isAnonymous && (
                <p className="text-[11px] text-ink-muted text-center">
                  {lang === 'hi'
                    ? 'पहले से Google में दुकान सेव है? '
                    : 'Have shops saved on Google? '}
                  <button
                    type="button"
                    onClick={handleGoogleClick}
                    disabled={signingIn}
                    className="font-semibold text-brand hover:underline"
                  >
                    {lang === 'hi' ? 'Google से खोलें' : 'Sign in with Google'}
                  </button>
                </p>
              )}
            </div>
          )}
        </div>
      </div>
      <ConfirmDialog
        open={Boolean(pendingDeleteShop)}
        title="Delete duplicate shop?"
        description={
          pendingDeleteShop
            ? `This will permanently delete "${pendingDeleteShop.shopName}" (${pendingDeleteShop.vendorId}) and its bills and stock items.`
            : ''
        }
        confirmLabel="Delete Shop"
        cancelLabel={t('cancel')}
        busy={deletingShop}
        onConfirm={handleConfirmDeleteShop}
        onCancel={() => setPendingDeleteShop(null)}
      />
    </div>
  );
};
