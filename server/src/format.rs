//! The vault object and the sync wire format. Everything is big-endian.
//!
//! ```text
//! magic   4 bytes  "PSV1" (stored vault, pull reply) or "PSP1" (push body)
//! header  u32 length + JSON
//! count   u32
//! record  u16 id length, id (UTF-8)
//!         u64 rev        (stored/pull: the server revision; push: the revision the device last saw, 0 = new)
//!         i64 updated    (unix ms, set by the device)
//!         u8  flags      (1 = deleted: a tombstone, blob empty)
//!         u32 blob length, blob (iv ‖ AES-GCM of 0x01 ‖ deflate-raw(JSON); opaque to the server)
//! ```
//!
//! The server never sees a key or plaintext: it only orders records by revision.

use serde::{Deserialize, Serialize};

pub const STORED: &[u8; 4] = b"PSV1";
pub const PUSH: &[u8; 4] = b"PSP1";
pub const MAX_ID: usize = 200;

/// Who may open the vault: the master-password parameters and the wrapped vault key. Not secret by itself.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Keys {
    #[serde(rename = "vaultId")]
    pub vault_id: String,
    pub kdf: serde_json::Value,
    #[serde(rename = "wrappedKey")]
    pub wrapped_key: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct Header {
    /// The newest revision in the vault.
    #[serde(default)]
    pub rev: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub keys: Option<Keys>,
    /// Pull replies: everything is here (the device asked for 0, or the vault was reset since).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub full: bool,
}

#[derive(Clone, Debug)]
pub struct Record {
    pub id: String,
    pub rev: u64,
    pub updated: i64,
    pub deleted: bool,
    pub blob: bytes::Bytes,
}

impl Record {
    pub fn encoded_len(&self) -> usize {
        2 + self.id.len() + 8 + 8 + 1 + 4 + self.blob.len()
    }
}

pub fn encode(magic: &[u8; 4], header: &impl Serialize, records: &[&Record]) -> Vec<u8> {
    let h = serde_json::to_vec(header).unwrap_or_default();
    let mut out = Vec::with_capacity(12 + h.len() + records.iter().map(|r| r.encoded_len()).sum::<usize>());
    out.extend_from_slice(magic);
    out.extend_from_slice(&(h.len() as u32).to_be_bytes());
    out.extend_from_slice(&h);
    out.extend_from_slice(&(records.len() as u32).to_be_bytes());
    for r in records {
        out.extend_from_slice(&(r.id.len() as u16).to_be_bytes());
        out.extend_from_slice(r.id.as_bytes());
        out.extend_from_slice(&r.rev.to_be_bytes());
        out.extend_from_slice(&r.updated.to_be_bytes());
        out.push(u8::from(r.deleted));
        out.extend_from_slice(&(r.blob.len() as u32).to_be_bytes());
        out.extend_from_slice(&r.blob);
    }
    out
}

struct Reader<'a> {
    b: &'a bytes::Bytes,
    at: usize,
}

impl Reader<'_> {
    fn take(&mut self, n: usize) -> anyhow::Result<bytes::Bytes> {
        anyhow::ensure!(self.at + n <= self.b.len(), "truncated");
        let s = self.b.slice(self.at..self.at + n);
        self.at += n;
        Ok(s)
    }
    fn u16(&mut self) -> anyhow::Result<u16> {
        Ok(u16::from_be_bytes(self.take(2)?.as_ref().try_into()?))
    }
    fn u32(&mut self) -> anyhow::Result<u32> {
        Ok(u32::from_be_bytes(self.take(4)?.as_ref().try_into()?))
    }
    fn u64(&mut self) -> anyhow::Result<u64> {
        Ok(u64::from_be_bytes(self.take(8)?.as_ref().try_into()?))
    }
}

pub fn decode<H: for<'de> Deserialize<'de>>(magic: &[u8; 4], b: &bytes::Bytes) -> anyhow::Result<(H, Vec<Record>)> {
    let mut r = Reader { b, at: 0 };
    anyhow::ensure!(r.take(4)?.as_ref() == magic, "bad magic");
    let hl = r.u32()? as usize;
    anyhow::ensure!(hl <= 64 << 10, "header too long");
    let header: H = serde_json::from_slice(&r.take(hl)?)?;
    let n = r.u32()? as usize;
    anyhow::ensure!(n <= 200_000, "too many records");
    let mut out = Vec::with_capacity(n);
    for _ in 0..n {
        let il = r.u16()? as usize;
        anyhow::ensure!(il > 0 && il <= MAX_ID, "bad id");
        let id = String::from_utf8(r.take(il)?.to_vec())?;
        let rev = r.u64()?;
        let updated = r.u64()? as i64;
        let flags = r.take(1)?[0];
        let bl = r.u32()? as usize;
        let blob = r.take(bl)?;
        out.push(Record { id, rev, updated, deleted: flags & 1 == 1, blob });
    }
    anyhow::ensure!(r.at == b.len(), "trailing bytes");
    Ok((header, out))
}
