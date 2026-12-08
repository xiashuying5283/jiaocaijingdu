import {initialize} from '/account-client.js';
try{await initialize();await import('/app.js');}catch(error){console.error(error.message);}
