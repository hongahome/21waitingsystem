import { Timestamp } from 'firebase/firestore';

export type AppMode = 'guest' | 'staff' | 'boss';

export type TicketStatus = 'waiting' | 'notified' | 'missed' | 'seated' | 'cancelled';
export type CancelledBy = 'none' | 'guest' | 'staff' | 'boss';
export type ReservationStatus = 'confirmed' | 'seated' | 'cancelled';

export interface StoreSettings {
  queueOpen: boolean;
  reservationsOpen: boolean;
  maxQueueTables: number;
  maxPartySizePerScan: number;
  splitTableThreshold: number;
  tier1MaxTables: number;
  tier2MinTables: number;
  tier2Minutes: number;
  tier3MinTables: number;
  tier3Minutes: number;
  callHoldMinutes: number;
  cutoffTime: string;
  beforeCutoffMaxTablesPerHour: number;
  afterCutoffMaxTablesPerHour: number;
  holdAlertMinutes: number;
  reservationLateMinutes: number;
  preOrderUrl?: string;
  updatedAt?: Timestamp;
}

export interface StorePrivateConfig {
  bossPin: string;
  staffEmails: string[];
  updatedAt?: Timestamp;
}

export const DEFAULT_SETTINGS: StoreSettings = {
  queueOpen: true,
  reservationsOpen: true,
  maxQueueTables: 13,
  maxPartySizePerScan: 8,
  splitTableThreshold: 5,
  tier1MaxTables: 4,
  tier2MinTables: 5,
  tier2Minutes: 30,
  tier3MinTables: 9,
  tier3Minutes: 45,
  callHoldMinutes: 5,
  cutoffTime: '18:00',
  beforeCutoffMaxTablesPerHour: 3,
  afterCutoffMaxTablesPerHour: 2,
  holdAlertMinutes: 30,
  reservationLateMinutes: 10,
  preOrderUrl: '',
};

export const DEFAULT_PRIVATE_CONFIG: StorePrivateConfig = {
  bossPin: '2121',
  staffEmails: [],
};

export interface QueueTicketPublic {
  id: string;
  dateStr: string;
  queueNumber: number;
  partySize: number;
  tablesNeeded: number;
  childChairs: number;
  aheadTablesAtJoin: number;
  status: TicketStatus;
  source: 'guest' | 'staff';
  acceptedSplitTable: boolean;
  acceptedLongWait: boolean;
  forceUnlocked: boolean;
  cancelledBy: CancelledBy;
  guestCancelDismissed: boolean;
  preOrderedAt?: Timestamp | null;
  preOrderedBy?: 'guest' | 'staff' | null;
  createdAt: Timestamp | null;
  notifiedAt: Timestamp | null;
  finishedAt: Timestamp | null;
  actualWaitMinutes: number | null;
  updatedAt: Timestamp | null;
}

export interface QueueTicketPrivate {
  ticketId: string;
  dateStr: string;
  phone: string;
  customerName: string;
  notes: string;
}

export interface QueueTicket extends QueueTicketPublic {
  phone?: string;
  customerName?: string;
  notes?: string;
}

export interface Reservation {
  id: string;
  dateStr: string;
  timeStr: string;
  customerName: string;
  phone: string;
  partySize: number;
  tablesNeeded: number;
  childChairs: number;
  notes: string;
  acceptedSplitTable: boolean;
  isOverbooked: boolean;
  isBossOverride: boolean;
  status: ReservationStatus;
  createdAt: Timestamp | null;
  finishedAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface LocalGuestSession {
  ticketId: string;
  dateStr: string;
  queueNumber: number;
  cancelSecret: string;
  phone: string;
}

// Public per-day reservation tally (numbers only, no PII). Guests read this so
// reservations due soon count toward the displayed wait (one shared timeline).
export interface ReservationLoadEntry {
  timeStr: string;
  tables: number;
}

export interface ReservationLoad {
  dateStr: string;
  entries: Record<string, ReservationLoadEntry>;
  updatedAt?: Timestamp | null;
}
