/**
 * Clinic E.164 phone normalization, validation, WhatsApp formatting,
 * and tokenized public PDF URL helpers for NETRA X.
 */

export const COUNTRY_CODES: { code: string; label: string }[] = [
  { code: '+91', label: 'IN +91' },
  { code: '+1', label: 'US/CA +1' },
  { code: '+44', label: 'UK +44' },
  { code: '+971', label: 'UAE +971' },
  { code: '+65', label: 'SG +65' },
  { code: '+61', label: 'AU +61' },
  { code: 'CUSTOM', label: 'Other' },
];

export function sanitizeCountryCode(rawCode?: string | null): string {
  const digits = String(rawCode || '+91').replace(/\D+/g, '');
  return digits ? `+${digits}` : '+91';
}

export function splitPhoneIntoCountryAndLocal(rawPhone?: string | null): {
  countryCode: string;
  localNumber: string;
} {
  const raw = String(rawPhone || '').trim();
  if (!raw) {
    return { countryCode: '+91', localNumber: '' };
  }
  const digits = raw.replace(/\D+/g, '');
  if (raw.startsWith('+91') && digits.length >= 12) {
    return { countryCode: '+91', localNumber: digits.slice(2, 12) };
  }
  for (const opt of COUNTRY_CODES) {
    if (opt.code === 'CUSTOM' || opt.code === '+91') continue;
    const ccDigits = opt.code.slice(1);
    if (raw.startsWith(opt.code) && digits.length > ccDigits.length + 4) {
      return { countryCode: opt.code, localNumber: digits.slice(ccDigits.length) };
    }
  }
  if (!raw.startsWith('+')) {
    if (digits.length === 11 && digits.startsWith('0')) {
      return { countryCode: '+91', localNumber: digits.slice(1) };
    }
    if (digits.length === 12 && digits.startsWith('91') && /^[6-9]/.test(digits.slice(2))) {
      return { countryCode: '+91', localNumber: digits.slice(2) };
    }
    if (digits.length === 10) {
      return { countryCode: '+91', localNumber: digits };
    }
  }
  const match = raw.match(/^\+(\d{1,3})\s*(.*)$/);
  if (match) {
    return {
      countryCode: `+${match[1]}`,
      localNumber: match[2].replace(/\D+/g, ''),
    };
  }
  return { countryCode: '+91', localNumber: digits };
}

/**
 * Validates and normalizes phone input into E.164 format (e.g. "+919876543210").
 */
export function validateClinicPhone(
  localInput: string,
  countryCode = '+91'
): { valid: boolean; error: string | null; e164: string } {
  const cc = sanitizeCountryCode(countryCode);
  let digits = String(localInput || '').replace(/\D+/g, '');

  if (!digits) {
    return {
      valid: false,
      error: cc === '+91' ? 'Enter a valid 10-digit mobile number' : 'Enter a valid phone number',
      e164: '',
    };
  }

  if (cc === '+91') {
    if (digits.length === 11 && digits.startsWith('0')) {
      digits = digits.slice(1);
    } else if (digits.length === 12 && digits.startsWith('91')) {
      digits = digits.slice(2);
    }
    if (!/^[6-9]\d{9}$/.test(digits)) {
      return {
        valid: false,
        error: 'Enter a valid 10-digit mobile number',
        e164: '',
      };
    }
    return { valid: true, error: null, e164: `+91${digits}` };
  }

  if (digits.length < 6 || digits.length > 15) {
    return {
      valid: false,
      error: 'Enter a valid phone number (6–15 digits)',
      e164: '',
    };
  }
  return { valid: true, error: null, e164: `${cc}${digits}` };
}

/**
 * Normalizes stored or free-form phone strings to E.164 (`+91XXXXXXXXXX`).
 */
export function normalizeToE164(rawPhone?: string | null, defaultCode = '+91'): string {
  const text = String(rawPhone || '').trim();
  if (!text) return '';
  const hasPlus = text.startsWith('+');
  let digits = text.replace(/\D+/g, '');
  if (!digits) return '';

  const ccDigits = sanitizeCountryCode(defaultCode).slice(1);
  if (hasPlus) {
    if (digits.startsWith('910') && digits.length === 13 && /^[6-9]/.test(digits.slice(3))) {
      digits = `91${digits.slice(3)}`;
    }
    return `+${digits}`;
  }
  if (digits.length === 11 && digits.startsWith('0')) {
    digits = digits.slice(1);
  }
  if (digits.length === 10) {
    return `+${ccDigits}${digits}`;
  }
  if (digits.length === 12 && digits.startsWith('91') && /^[6-9]/.test(digits.slice(2))) {
    return `+${digits}`;
  }
  return `+${digits}`;
}

/**
 * Returns WhatsApp-compatible digit string (`919876543210` without '+' or spaces).
 */
export function toWhatsAppDigits(rawPhone?: string | null, defaultCode = '+91'): string {
  const e164 = normalizeToE164(rawPhone, defaultCode);
  return e164.replace(/\D+/g, '');
}

/**
 * Formats E.164 phones cleanly for clinic UI (`+91 98765 43210`).
 */
export function formatDisplayPhone(rawPhone?: string | null, defaultCode = '+91'): string {
  const e164 = normalizeToE164(rawPhone, defaultCode);
  if (!e164) return '';
  if (e164.startsWith('+91') && e164.length === 13) {
    return `+91 ${e164.slice(3, 8)} ${e164.slice(8)}`;
  }
  return e164;
}

export function buildPublicSignedReportUrl(
  visitId?: number | null,
  reportToken?: string | null,
  recordId?: string | null
): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  if (visitId && reportToken) {
    return `${origin}/api/public/reports/${visitId}?token=${encodeURIComponent(reportToken)}`;
  }
  if (visitId) {
    return `${origin}/api/visits/${visitId}/report.pdf`;
  }
  if (recordId) {
    return `${origin}/api/v1/screenings/${recordId}/report.pdf`;
  }
  return origin;
}

