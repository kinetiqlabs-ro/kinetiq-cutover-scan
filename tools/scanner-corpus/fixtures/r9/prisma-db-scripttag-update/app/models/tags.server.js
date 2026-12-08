import db from "../db.server";
export const markRemoved = (id) => db.scriptTag.update({ where: { id }, data: { removed: true } });
