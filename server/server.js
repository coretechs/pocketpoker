// server/server.js — express + socket.io bootstrap.
//
// Static serving lives here; game state lives in lobby.js (rooms over the
// engine), chip-stack persistence in stacks.js, socket ↔ player binding in
// connection.js, the protocol v1 handlers in handlers.js, and the /admin
// back office in admin.js. Run directly to serve, or `start()` from tests.

const compress = require("compression"),
	socketio = require("socket.io"),
	express = require("express"),
	favicon = require("serve-favicon"),
	http = require("node:http"),
	path = require("node:path"),
	{ Sessions } = require("./connection.js"),
	{ Lobby, DEFAULTS } = require("./lobby.js"),
	{ StackStore } = require("./stacks.js"),
	{ wire } = require("./handlers.js"),
	{ wireAdmin, DEFAULT_PASSWORD } = require("./admin.js");

const ROOT = path.join(__dirname, "..");

function buildApp () {
	let app = express();

	app.use(favicon(path.join(ROOT, "images/favicon.ico")));
	app.use("/css", express.static(path.join(ROOT, "css")));
	app.use("/images", express.static(path.join(ROOT, "images")));
	app.use("/client", express.static(path.join(ROOT, "client")));
	app.use(compress());

	app.get("/", (req, res) => {
		res.sendFile(path.join(ROOT, "html/index.html"));
	});

	// the admin back office page; its data is gated by adminLogin over the
	// socket bus, so the shell itself carries nothing secret
	app.get("/admin", (req, res) => {
		res.sendFile(path.join(ROOT, "html/admin.html"));
	});

	return app;
}

function start ({ port = process.env.PORT || 8442, options = {}, stacksPath = path.join(ROOT, "stacks.json"), adminPassword, adminThrottle } = {}) {
	let app = buildApp(),
		server = http.createServer(app),
		io = socketio(server, { cors: { origin: "*" } }),
		sessions = new Sessions(),
		stacks = new StackStore(stacksPath),
		lobby = new Lobby({ io: io, sessions: sessions, stacks: stacks, options: Object.assign({}, DEFAULTS, options) });

	let adminPw = adminPassword || process.env.ADMIN_PASSWORD;
	if(!adminPw) console.warn('[admin] ADMIN_PASSWORD is not set — the default "' + DEFAULT_PASSWORD + '" is in effect; set it for anything beyond localhost');

	wire(io, lobby, sessions, lobby.deps.options);
	let admin = wireAdmin(io, lobby, sessions, adminPw, adminThrottle);
	lobby.deps.adminSync = admin.push;

	return new Promise(resolve => {
		server.listen(port, () => {
			resolve({
				server: server,
				io: io,
				lobby: lobby,
				sessions: sessions,
				stacks: stacks,
				port: server.address().port,
				close: () => new Promise(res => {
					io.close();
					lobby.halt();          // rooms stop cycling hands behind the closed door
					sessions.clearGrace(); // no seat stands itself up after the grace lapses
					server.close(res);
				})
			});
		});
	});
}

if(require.main === module) {
	start().then(srv => {
		console.log("Express server started on port " + srv.port);
	});
}

module.exports = { start: start, DEFAULTS: DEFAULTS };