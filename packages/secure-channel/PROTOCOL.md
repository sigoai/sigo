# Secure channel v2

The parties use the NK pattern from [Noise revision 34](https://noiseprotocol.org/noise.html), with the protocol name `Noise_NK_P256_AESGCM_SHA256`. P256 is a Sigo DH instantiation: public keys are 65-byte uncompressed SEC1 points (04, X, Y), and DH is the 32-byte WebCrypto ECDH shared secret. Use the Noise AES-256-GCM nonce and tag encoding and HKDF-SHA-256 with empty info. All algorithms use [WebCrypto](https://www.w3.org/TR/webcrypto/). Frame boundaries are supplied by a reliable, ordered, duplex carrier, with an absolute frame limit of 65,536 bytes.

## Handshake

All integer fields are unsigned big-endian. `ascii8(s)` is the byte length of a nonempty printable ASCII string (0x21 through 0x7e) as a u8 followed by its bytes. Environment IDs have at most 255 bytes, and early operation names have at most 63 bytes. Strings are matched exactly.

- Prologue: ASCII `Sigo secure channel`, byte 0x00, version u16 (0x0002), `ascii8(environmentId)`. The responder static public key from the verified environment certificate is the NK pre-message.
- Flight 1 (`e, es`): initiator ephemeral public point, then Noise `EncryptAndHash` of the client payload. Payload: device ECDSA public point, its 64-byte raw ECDSA-P256-SHA256 signature (r || s), then the early intent. An absent intent is one zero byte. A present intent is `ascii8(operation)` followed by 0 to 1,024 opaque bytes. The signed bytes are ASCII `Sigo secure channel device proof`, byte 0x00, the 32-byte Noise handshake hash after `es` and before the encrypted payload, the device public point, and the encoded early intent. This covers the prologue, both DH identities available in the first flight, and the complete early intent. Flight 1 payload is at most 2,048 bytes.
- Flight 2 (`e, ee`): responder ephemeral public point, then Noise `EncryptAndHash` of the reply payload (0 to 2,048 bytes). Split yields initiator-to-responder and responder-to-initiator transport keys in that order. Each direction starts at nonce 0.
- The first initiator transport record is an empty authentication acknowledgement (type 0x00). A responder may begin sending immediately after its reply. It must await `Session.authenticated` before requests that require proof the peer received that particular reply, including credential redemption. The responder cannot emit stream events to its dispatcher before this acknowledgement.

The first flight proves possession of a device signing key when that flight was created. It is inherently replayable. The early-data hook receives `replayable: true` on every first flight and runs only for devices accepted as Trusted and operation names explicitly configured with a handler. Handlers are for bounded reads or subscriptions safe to repeat. All remaining requests must wait for the acknowledgement. An observer that copies the first flight has neither the client ephemeral secret nor the response keys produced by the fresh responder ephemeral.

## Transport

Each transport record begins with a type byte in the Noise plaintext. Transport AEAD uses empty associated data and an implicit counter. Rekey is an empty type 0x01 record encrypted under the old direction key. After that record the sender and receiver apply Noise `Rekey()` (encrypt 32 zero bytes with the reserved all-ones counter and take the first 32 ciphertext bytes). The ordinary counter continues without resetting. A sending direction rotates after at most 4,096 application records, or before the next application record when a used key is at least one hour old, whichever comes first. The receiver applies rotation in the order it receives authenticated markers. Counters never reach 2^53. The Local owner variant uses the same mux in plaintext and relies on its trusted carrier to authenticate the owner.

The remaining record types are mux frames. Each starts with type u8 and nonzero stream ID u32. Initiator IDs are odd and responder IDs are even. Each side opens IDs in increasing order.

- 0x10 OPEN: priority u8 (0 control, 1 interactive terminal, 2 metadata, 3 background terminal, 4 bulk), flags u8 (bit 0 compressible), up to 1,024 bytes of stream metadata.
- 0x11 DATA: flags u8 (bit 0 start, bit 1 end, bit 2 compressed). Start carries original message length u32 and encoded message length u32 after the flags. Remaining bytes are the current chunk. The encoded length excludes chunk headers. The compressed flag is set only on the start chunk. No other message may be interleaved on the same stream.
- 0x12 CREDIT: complete u8 (0 or 1), amount u32. Both directions start with 256 KiB of credit. DATA charges the bytes following the mux header, including length fields. At the credit threshold the receiver grants more credit to finish the message. Consuming the complete message grants the remainder and releases the sender's next message. The receiver allows one unread message per stream at a time.
- 0x13 CLOSE: no payload. Closes the sending half after queued data. Both sides may continue reading until the other half closes.
- 0x14 RESET: no payload. Aborts both halves.

Each message is at most 64 MiB. The session allows 128 concurrent streams and reserves at most 128 MiB across outgoing and incoming messages. Each half keeps one application write or unread message. Data chunks fit both the carrier limit and a 16 KiB scheduling quantum. One frame is chosen and sent at a time, rechecking priority after carrier backpressure. Equal priority streams rotate. Stream-opening frames retain their stream-ID order.

Compression uses independent raw DEFLATE streams and requires the OPEN flag. Only messages at least 1,024 bytes that become smaller are sent compressed. Senders prepare large compressed messages in bounded work slices so the scheduler can service other streams. Both terminal classes prohibit compression. Original lengths and session memory limits are checked before decompressing.

## Fixed interoperability vector

[The v2 wire vector](test/noise-vector.ts) uses Environment `vector-a`, P-256 private scalars 1 (responder static), 2 (initiator ephemeral), 3 (responder ephemeral), and 4 (initiator device signing). These public fixtures use small, fixed scalars solely for reproduction. An independent OpenSSL-backed implementation using Node's `node:crypto` generated the vector. Feed the first flight as captured, including its fixed ECDSA signature. The early operation is `read` with payload `1020`, and the reply payload is `a0b0`. After the client acknowledgement (nonce 0) and rekey marker (nonce 1), the first OPEN frame uses the derived key at nonce 2.
