import {FinanceError} from './exchange.mjs';

const ADDRESS=/^(?:bc1[a-z0-9]{11,87}|[13][a-km-zA-HJ-NP-Z1-9]{25,34})$/;

export function walletAddresses(env){
  const primary=env.WALLET_ADDRESS?.trim(),extra=env.WALLET_EXTRA_ADDRESSES?.trim();
  const addresses=[...new Set([primary,...(extra?extra.split(/[\s,]+/):[])])].sort();
  if(addresses.length>5||addresses.some(address=>!ADDRESS.test(address||'')))throw new FinanceError('invalid_request',400);
  return addresses;
}

// Preserve one-address backup and transfer signatures from older releases.
export const walletScopeKey=addresses=>addresses.length===1?addresses[0]:addresses;
