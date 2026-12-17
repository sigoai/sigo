//! Upstream data/landing record handlers for the terminal records channel.

use std::sync::atomic::Ordering;
use std::time::Instant;

use sigo_records::records::{
    DownstreamRecord, FileUploadStatus, InputReceiptResult, InputRejection, UnmountReason,
    UpstreamRecord,
};
use sigo_types::sync::MutexExt;

use crate::cursor::now_epoch_ms;
use crate::manager::TerminalStreams;
use crate::records::{ChannelOutboundTx, ChannelState, INTERACTIVE_YIELD_MS, send_record};
use crate::terminal_images::{LandingChunk, LandingKind};

impl ChannelState {
    pub(crate) fn handle_data_record(
        &mut self,
        record: UpstreamRecord,
        streams: &TerminalStreams,
        out_tx: &ChannelOutboundTx,
        _presence_key: &str,
        now_ms: impl Fn() -> u64,
    ) {
        match record {
            UpstreamRecord::Input {
                mount_id,
                epoch,
                seq,
                data,
                trace,
            } => {
                let hop_start = Instant::now();
                let Some(m) = self.mounts.get(&mount_id) else {
                    send_record(
                        &DownstreamRecord::InputReceipt {
                            mount_id,
                            seq,
                            result: InputReceiptResult::Rejected {
                                reason: InputRejection::Unmounted,
                            },
                        },
                        &mut self.encode_scratch,
                        out_tx,
                    );
                    send_record(
                        &DownstreamRecord::Unmounted {
                            mount_id,
                            reason: UnmountReason::Unmounted,
                        },
                        &mut self.encode_scratch,
                        out_tx,
                    );
                    return;
                };
                self.focused_mount_id
                    .store(u64::from(mount_id), Ordering::Relaxed);
                self.interactive_yield_until_ms.store(
                    now_ms().saturating_add(INTERACTIVE_YIELD_MS),
                    Ordering::Relaxed,
                );
                m.images.lock_unpoisoned().supersede();
                let receipt = {
                    let g = m.control.state.lock_unpoisoned();
                    match &g.lease {
                        None => InputReceiptResult::Rejected {
                            reason: InputRejection::NotHeld,
                        },
                        Some(lease) if lease.viewer_id != m.viewer_id || lease.suspended => {
                            InputReceiptResult::Rejected {
                                reason: InputRejection::NotHeld,
                            }
                        }
                        Some(_) if g.epoch != epoch => InputReceiptResult::Rejected {
                            reason: InputRejection::StaleEpoch,
                        },
                        Some(lease) => match lease.writer.send_input(&data) {
                            Ok(()) => {
                                streams.inner.tracer.record_input_hop(hop_start.elapsed());
                                InputReceiptResult::Accepted {
                                    written_at: trace.then(now_epoch_ms),
                                }
                            }
                            Err(_) => InputReceiptResult::Rejected {
                                reason: InputRejection::Unavailable,
                            },
                        },
                    }
                };
                send_record(
                    &DownstreamRecord::InputReceipt {
                        mount_id,
                        seq,
                        result: receipt,
                    },
                    &mut self.encode_scratch,
                    out_tx,
                );
            }
            UpstreamRecord::Reply {
                mount_id,
                epoch,
                seq,
                data,
            } => {
                let Some(m) = self.mounts.get(&mount_id) else {
                    send_record(
                        &DownstreamRecord::InputReceipt {
                            mount_id,
                            seq,
                            result: InputReceiptResult::Rejected {
                                reason: InputRejection::Unmounted,
                            },
                        },
                        &mut self.encode_scratch,
                        out_tx,
                    );
                    send_record(
                        &DownstreamRecord::Unmounted {
                            mount_id,
                            reason: UnmountReason::Unmounted,
                        },
                        &mut self.encode_scratch,
                        out_tx,
                    );
                    return;
                };
                let receipt = {
                    let g = m.control.state.lock_unpoisoned();
                    match &g.lease {
                        None => InputReceiptResult::Rejected {
                            reason: InputRejection::NotHeld,
                        },
                        Some(lease) if lease.viewer_id != m.viewer_id || lease.suspended => {
                            InputReceiptResult::Rejected {
                                reason: InputRejection::NotHeld,
                            }
                        }
                        Some(_) if g.epoch != epoch => InputReceiptResult::Rejected {
                            reason: InputRejection::StaleEpoch,
                        },
                        Some(lease) => match lease.writer.send_automatic_input(&data) {
                            Ok(()) => InputReceiptResult::Accepted { written_at: None },
                            Err(_) => InputReceiptResult::Rejected {
                                reason: InputRejection::Unavailable,
                            },
                        },
                    }
                };
                send_record(
                    &DownstreamRecord::InputReceipt {
                        mount_id,
                        seq,
                        result: receipt,
                    },
                    &mut self.encode_scratch,
                    out_tx,
                );
            }
            UpstreamRecord::Cell {
                mount_id,
                width,
                height,
            } => {
                // Cache display facts on the mount even before `Take` so they sync
                // immediately once this viewer acquires a lease (SIGO-353, SIGO-839).
                if let Some(m) = self.mounts.get_mut(&mount_id) {
                    m.display.cell = Some([u32::from(width), u32::from(height)]);
                    m.control.apply_display_facts(m.viewer_id, &m.display);
                }
            }
            UpstreamRecord::Colors {
                mount_id,
                fg,
                bg,
                cursor,
            } => {
                if let Some(m) = self.mounts.get_mut(&mount_id) {
                    m.display.fg = Some(format!("#{fg:06x}"));
                    m.display.bg = Some(format!("#{bg:06x}"));
                    m.display.cursor = Some(format!("#{cursor:06x}"));
                    m.control.apply_display_facts(m.viewer_id, &m.display);
                }
            }
            UpstreamRecord::Image {
                mount_id,
                paste_id,
                epoch,
                seq,
                image_type,
                total,
                offset,
                last: _,
                bracketed,
                data,
            } => {
                let Some(m) = self.mounts.get(&mount_id) else {
                    send_record(
                        &DownstreamRecord::InputReceipt {
                            mount_id,
                            seq,
                            result: InputReceiptResult::Rejected {
                                reason: InputRejection::Unmounted,
                            },
                        },
                        &mut self.encode_scratch,
                        out_tx,
                    );
                    send_record(
                        &DownstreamRecord::Unmounted {
                            mount_id,
                            reason: UnmountReason::Unmounted,
                        },
                        &mut self.encode_scratch,
                        out_tx,
                    );
                    return;
                };
                self.focused_mount_id
                    .store(u64::from(mount_id), Ordering::Relaxed);
                self.interactive_yield_until_ms.store(
                    now_ms().saturating_add(INTERACTIVE_YIELD_MS),
                    Ordering::Relaxed,
                );
                if let Err(reason) = m.control.holds(m.viewer_id, epoch) {
                    m.images.lock_unpoisoned().drop_transfer(paste_id);
                    send_record(
                        &DownstreamRecord::InputReceipt {
                            mount_id,
                            seq,
                            result: InputReceiptResult::Rejected { reason },
                        },
                        &mut self.encode_scratch,
                        out_tx,
                    );
                    return;
                }
                let route = m.stream.landing_route();
                m.images.lock_unpoisoned().receive(
                    LandingChunk {
                        paste_id,
                        epoch,
                        total,
                        offset,
                        kind: LandingKind::Image {
                            image_type,
                            bracketed,
                        },
                        data,
                    },
                    route,
                );
                send_record(
                    &DownstreamRecord::InputReceipt {
                        mount_id,
                        seq,
                        result: InputReceiptResult::Accepted { written_at: None },
                    },
                    &mut self.encode_scratch,
                    out_tx,
                );
            }
            UpstreamRecord::PasteCancel { mount_id, paste_id } => {
                let Some(m) = self.mounts.get(&mount_id) else {
                    send_record(
                        &DownstreamRecord::Unmounted {
                            mount_id,
                            reason: UnmountReason::Unmounted,
                        },
                        &mut self.encode_scratch,
                        out_tx,
                    );
                    return;
                };
                m.images.lock_unpoisoned().cancel(paste_id);
            }
            UpstreamRecord::FileUpload {
                mount_id,
                paste_id,
                epoch,
                total,
                offset,
                name,
                data,
            } => {
                let Some(m) = self.mounts.get(&mount_id) else {
                    send_record(
                        &DownstreamRecord::FileUploaded {
                            mount_id,
                            paste_id,
                            status: FileUploadStatus::Rejected,
                        },
                        &mut self.encode_scratch,
                        out_tx,
                    );
                    send_record(
                        &DownstreamRecord::Unmounted {
                            mount_id,
                            reason: UnmountReason::Unmounted,
                        },
                        &mut self.encode_scratch,
                        out_tx,
                    );
                    return;
                };
                if m.control.holds(m.viewer_id, epoch).is_err() {
                    m.images.lock_unpoisoned().drop_transfer(paste_id);
                    send_record(
                        &DownstreamRecord::FileUploaded {
                            mount_id,
                            paste_id,
                            status: FileUploadStatus::Rejected,
                        },
                        &mut self.encode_scratch,
                        out_tx,
                    );
                    return;
                }
                let route = m.stream.landing_route();
                m.images.lock_unpoisoned().receive(
                    LandingChunk {
                        paste_id,
                        epoch,
                        total,
                        offset,
                        kind: LandingKind::FileUpload { name },
                        data,
                    },
                    route,
                );
            }
            _ => {}
        }
    }
}
