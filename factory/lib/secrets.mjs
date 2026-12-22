// Keys that must never reach the agent or a committed file.
const KEYS = /\b(ATATT3|ATCTT3|ATBB)[A-Za-z0-9_\-=]{16,}|\bgh[pousr]_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{30,}|\bsk-ant-[A-Za-z0-9_-]{20,}/;
export const hasKey = (text) => KEYS.test(String(text || ''));
