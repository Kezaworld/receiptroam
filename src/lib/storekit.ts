// ReceiptRoam membership (StoreKit 2 via the ReceiptRoamStoreKit Swift bridge).
//
// Pricing chosen by Clare (Oct 29, 2026): first month free on both plans,
// then $4.99/month or $49/year. Premium is the whole app — no free tier
// after the free month.
//
// Business package ($9.99/user/month or $99/user/year, higher limits) is a
// later update: per-user seats need accounts, which v1 does not have.

import { Capacitor, registerPlugin } from '@capacitor/core';

export const PRODUCT_IDS = {
  monthly: 'com.receiptroam.app.monthly',
  yearly: 'com.receiptroam.app.yearly',
} as const;

export const PREMIUM_PRICES = {
  monthly: '$4.99/month',
  yearly: '$49/year',
} as const;

export const FREE_TRIAL_TEXT = 'first month free';

interface StoreKitPlugin {
  purchase(options: { productId: string }): Promise<{ active: boolean }>;
  restore(): Promise<{ active: boolean }>;
  getEntitlement(): Promise<{ active: boolean; productId?: string }>;
}

const StoreKit = registerPlugin<StoreKitPlugin>('ReceiptRoamStoreKit');

export async function purchase(productId: string): Promise<boolean> {
  if (!Capacitor.isNativePlatform()) return false;
  const r = await StoreKit.purchase({ productId });
  return !!r.active;
}

export async function restorePurchases(): Promise<boolean> {
  if (!Capacitor.isNativePlatform()) return false;
  const r = await StoreKit.restore();
  return !!r.active;
}

export async function checkEntitlement(): Promise<{ active: boolean; productId?: string }> {
  // Preview builds only (VITE_RECEIPTROAM_PREVIEW=1): unlocked for Clare's testing.
  // Must NEVER be set in a store release build.
  if (import.meta.env.VITE_RECEIPTROAM_PREVIEW === '1') return { active: true };
  if (!Capacitor.isNativePlatform()) return { active: true }; // web preview: unlocked
  return StoreKit.getEntitlement();
}
