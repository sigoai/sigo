//! Delivery Proof RPC request parsing and response projection.
use std::str::FromStr;

use sigo_protocol::bots::v1::{
    GetProofDiffRequest, GetProofDiffResponse, ListDeliveryProofsRequest,
    ListDeliveryProofsResponse, SubmitDeliveryProofRequest, SubmitDeliveryProofResponse,
};
use sigo_rpc::Trailer;
use sigo_types::error::IntoDomainError;
use sigo_types::id::IdError;

use super::{ProofCoordinator, ProofError};

fn parse_id<T: FromStr<Err = IdError>>(
    value: &str,
    message: &'static str,
) -> Result<T, ProofError> {
    value
        .trim()
        .parse()
        .map_err(|source| ProofError::InvalidId { message, source })
}

fn trailer(error: ProofError) -> Trailer {
    error.into_domain_error().into()
}

impl ProofCoordinator {
    pub(crate) async fn list_delivery_proofs(
        &self,
        request: &ListDeliveryProofsRequest,
    ) -> Result<ListDeliveryProofsResponse, Trailer> {
        let bot_id = parse_id(&request.bot_id, "Invalid botId.").map_err(trailer)?;
        let task_id = (!request.task_id.trim().is_empty())
            .then(|| parse_id(&request.task_id, "Invalid taskId."))
            .transpose()
            .map_err(trailer)?;
        let proofs = self
            .list_for_bot(&bot_id, task_id.as_ref())
            .await
            .map_err(trailer)?;
        Ok(ListDeliveryProofsResponse {
            proofs_json: proofs
                .iter()
                .filter_map(|proof| serde_json::to_string(proof).ok())
                .collect(),
        })
    }

    pub(crate) async fn get_proof_diff(
        &self,
        request: &GetProofDiffRequest,
    ) -> Result<GetProofDiffResponse, Trailer> {
        let bot_id = parse_id(&request.bot_id, "Invalid GetProofDiffRequest.").map_err(trailer)?;
        let proof_id =
            parse_id(&request.proof_id, "Invalid GetProofDiffRequest.").map_err(trailer)?;
        let path = request.file_path.trim();
        let proof = self
            .proof_diff(&bot_id, &proof_id, (!path.is_empty()).then_some(path))
            .await
            .map_err(trailer)?;
        Ok(GetProofDiffResponse {
            proof_id: proof.id.into_inner(),
            task_number: proof.task_number,
            title: proof.title,
            additions: proof.additions,
            deletions: proof.deletions,
            total_files: proof.total_files,
            files_json: proof
                .files
                .iter()
                .filter_map(|file| serde_json::to_string(file).ok())
                .collect(),
        })
    }

    pub(crate) async fn submit_delivery_proof(
        &self,
        request: &SubmitDeliveryProofRequest,
    ) -> Result<SubmitDeliveryProofResponse, Trailer> {
        let bot_id =
            parse_id(&request.bot_id, "Invalid SubmitDeliveryProofRequest.").map_err(trailer)?;
        let task_id =
            parse_id(&request.task_id, "Invalid SubmitDeliveryProofRequest.").map_err(trailer)?;
        let payload = serde_json::from_str(&request.payload_json)
            .map_err(ProofError::InvalidPayload)
            .map_err(trailer)?;
        let outcome = self
            .submit(&bot_id, &task_id, payload)
            .await
            .map_err(trailer)?;
        Ok(SubmitDeliveryProofResponse {
            proof_json: serde_json::to_string(&outcome.proof)
                .map_err(ProofError::Encode)
                .map_err(trailer)?,
            card_json: serde_json::to_string(&outcome.card)
                .map_err(ProofError::Encode)
                .map_err(trailer)?,
            task_json: serde_json::to_string(&outcome.task)
                .map_err(ProofError::Encode)
                .map_err(trailer)?,
            bot: Some(outcome.bot.into()),
        })
    }
}
