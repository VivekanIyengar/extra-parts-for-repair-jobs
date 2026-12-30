// Sending a requested part to the car owner, a phone yes, or removing it. On the
// store: /apps/repair-jobs/<job id>/requests/<request id>/send, /yes, /withdraw,
// /decide or /remove
export {
  changeRequest as action,
  changeRequest as loader,
} from "../store-request.server";
