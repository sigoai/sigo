const mac = navigator.userAgent.includes("Mac");

export const MOD = mac ? "Meta" : "Control";
export const documentStart = mac ? "{Meta>}{ArrowUp}{/Meta}" : "{Control>}{Home}{/Control}";
export const documentEnd = mac ? "{Meta>}{ArrowDown}{/Meta}" : "{Control>}{End}{/Control}";

export const submitComment = `{${MOD}>}{Enter}{/${MOD}}`;
export const undo = `{${MOD}>}z{/${MOD}}`;
export const redo = `{${MOD}>}{Shift>}z{/Shift}{/${MOD}}`;
