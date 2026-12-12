// server/server.js — express + socket.io bootstrap.
//
// Static serving lives here; game state lives in lobby.js (rooms over the
// engine), socket ↔ player binding in connection.js, and the protocol v1
// handlers in handlers.js. Run directly to serve, or `start()` from tests.

"use strict";

const compress = require("compression"),
	socketio = require("socket.io"),
	express = require("express"),
	favicon = require("serve-favicon"),
	cors = require("cors"),
	http = require("http"),
	fs = require("fs"),
	path = require("path"),
	{ Sessions } = require("./connection.js"),
	{ Lobby, DEFAULTS } = require("./lobby.js"),
	{ wire } = require("./handlers.js");

const ROOT = path.join(__dirname, "..");

function buildApp () {
	let app = express();

	app.set("json spaces", 2);
	app.use(cors());
	app.use(favicon(path.join(ROOT, "images/favicon.ico")));
	app.use("/css", express.static(path.join(ROOT, "css")));
	app.use("/images", express.static(path.join(ROOT, "images")));
	app.use(compress());

	app.locals.clientcss = fs.readFileSync(path.join(ROOT, "css/client.css"), "utf8");
	app.locals.clientjs = fs.readFileSync(path.join(ROOT, "client/client.js"), "utf8");

	app.get("/", (req, res) => {
		res.sendFile(path.join(ROOT, "html/index.html"));
	});

	app.get("/client.css", (req, res, next) => {
		res.type("text/css");
		res.send(app.locals.clientcss);
		next();
	});

	app.get("/client.js", (req, res, next) => {
		res.type("application/javascript");
		res.send(app.locals.clientjs);
		next();
	});

	return app;
}

function start ({ port = process.env.PORT || 8442, options = {} } = {}) {
	let app = buildApp(),
		server = http.createServer(app),
		io = socketio(server, { cors: { origin: "*" } }),
		sessions = new Sessions(),
		lobby = new Lobby({ io: io, sessions: sessions, options: Object.assign({}, DEFAULTS, options) });

	wire(io, lobby, sessions, lobby.deps.options);

	return new Promise(resolve => {
		server.listen(port, () => {
			resolve({
				server: server,
				io: io,
				lobby: lobby,
				sessions: sessions,
				port: server.address().port,
				close: () => new Promise(res => {
					io.close();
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