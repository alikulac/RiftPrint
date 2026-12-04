sap.ui.define(
	[
		"sap/rsh/eam/lib/common/base/BaseViewChild.controller",
		"sap/m/MessageToast",
		"sap/ui/model/Filter",
		"sap/ui/model/FilterOperator",
		"sap/ui/model/Sorter",
		"sap/ui/core/format/DateFormat"
	],
	function (BaseViewChildController, MessageToast, Filter, FilterOperator, Sorter, DateFormat) {
		"use strict";

		// Fields read for each operation (used for the order header line and the operation columns)
		var SELECT_FIELDS = [
			"MaintenanceOrder",
			"MaintenanceOrderDesc",
			"OrderType",
			"MaintPriorityDesc",
			"MaintenanceNotification",
			"TechnicalObjectLabel",
			"TechnicalObjectDescription",
			"MaintenanceOrderOperation",
			"MaintenanceOrderSubOperation",
			"OperationDescription",
			"OperationControlKey",
			"WorkCenter",
			"Plant",
			"OperationTechnicalObjectLabel",
			"OperationTechnicalObjectDesc",
			"OrderOperationStartDateTime",
			"OrderOperationEndDateTime",
			"OperationDuration",
			"OperationDurationUnit",
			"OperationPlannedWork",
			"OperationPlannedWorkUnit",
			"ActualWorkQuantity",
			"ActualWorkQuantityUnit",
			"ProcessingStatusText",
			"MaintOrdOpCnctntdActvUserSts",
			"ConcatenatedAssignedPersonsTxt",
			"OrderOperationRowLevel"
		];

		// Edm.Decimal values arrive as strings: never combine them when merging duplicate rows
		var NUMERIC_FIELDS = ["OperationDuration", "OperationPlannedWork", "ActualWorkQuantity"];

		return BaseViewChildController.extend("zrift.rsh.eam.ordergantts1.mvc.ordergantt.actions.OperationList.controller", {
			onInitMembers: function () {
				this._oDateTimeFormat = DateFormat.getDateTimeInstance({ style: "short" });
			},

			// Opens a print-ready list (save as PDF via the browser print dialog) of all operations of the selected orders
			open: function () {
				var aOrders = this._getSelectedOrders();
				if (aOrders.length === 0) {
					MessageToast.show(this.oBundle.getText("RiftPrintNoOrdersSelected"));
					return;
				}

				// The window must be opened synchronously in the press handler, otherwise popup blockers interfere
				var oWindow = window.open("", "_blank");
				if (!oWindow) {
					MessageToast.show(this.oBundle.getText("OperationListPopupBlocked"));
					return;
				}
				this._writeDocument(oWindow, "<p class='info'>" + this._esc(this.oBundle.getText("OperationListLoading")) + "</p>", false);

				this._readOperations(aOrders).then(
					function (aOperations) {
						this._writeDocument(oWindow, this._buildContent(aOrders, aOperations), true);
					}.bind(this),
					function () {
						this._writeDocument(oWindow, "<p class='info'>" + this._esc(this.oBundle.getText("OperationListLoadError")) + "</p>", false);
					}.bind(this)
				);
			},

			// Returns [{ order: "4000123", parentRowId: "..." }] for each selected order (operation rows count for their order)
			_getSelectedOrders: function () {
				var aContexts = this.controllers.orderGantt.getSelectedBindingContexts();
				var aOrders = [];
				var oSeen = {};

				aContexts.forEach(function (oContext) {
					var oRow = oContext.getObject();
					if (!oRow || !oRow.MaintenanceOrder || oSeen[oRow.MaintenanceOrder]) {
						return;
					}
					oSeen[oRow.MaintenanceOrder] = true;
					aOrders.push({
						order: oRow.MaintenanceOrder,
						parentRowId: oRow.OrderOperationRowLevel === 0 ? oRow.OrderOperationRowID : oRow.OrderOperationParentRowID
					});
				});
				return aOrders;
			},

			// Reads the operation rows of the given orders with the same filters as the board
			_readOperations: function (aOrders) {
				var aOrderFilters = aOrders.map(function (oOrder) {
					return new Filter({
						and: true,
						filters: [
							new Filter("MaintenanceOrder", FilterOperator.EQ, oOrder.order),
							new Filter("OrderOperationParentRowID", FilterOperator.EQ, oOrder.parentRowId)
						]
					});
				});
				var aFilters = [new Filter({ filters: aOrderFilters, and: false })];
				var oBoardFilter = this.controllers.ordergantt.filters.get();
				if (oBoardFilter) {
					aFilters.push(oBoardFilter);
				}

				return new Promise(
					function (resolve, reject) {
						this.oModel.read("/C_RSHOrdersAndOperations", {
							filters: [new Filter({ filters: aFilters, and: true })],
							sorters: [
								new Sorter("MaintenanceOrder"),
								new Sorter("MaintenanceOrderOperation"),
								new Sorter("MaintenanceOrderSubOperation")
							],
							urlParameters: { $select: SELECT_FIELDS.join(",") },
							success: function (oData) {
								var aRows = (oData.results || []).filter(function (oRow) {
									return oRow.OrderOperationRowLevel !== 0;
								});
								resolve(this._mergeDuplicates(aRows));
							}.bind(this),
							error: reject
						});
					}.bind(this)
				);
			},

			// The service can return the same operation several times (e.g. once per user status).
			// Rows with the same order / operation / sub-operation are merged into one; fields whose
			// values differ between those rows are combined (e.g. "UNSC, UNPL"), identical values are kept once.
			_mergeDuplicates: function (aRows) {
				var aMerged = [];
				var oByKey = {};

				aRows.forEach(function (oRow) {
					var sKey = [oRow.MaintenanceOrder, oRow.MaintenanceOrderOperation, oRow.MaintenanceOrderSubOperation || ""].join("|");
					var oExisting = oByKey[sKey];
					if (!oExisting) {
						oExisting = oByKey[sKey] = jQuery.extend({}, oRow);
						aMerged.push(oExisting);
						return;
					}
					SELECT_FIELDS.forEach(function (sField) {
						var vOld = oExisting[sField];
						var vNew = oRow[sField];
						if (vNew === null || vNew === undefined || vNew === "") {
							return;
						}
						if (vOld === null || vOld === undefined || vOld === "") {
							oExisting[sField] = vNew;
							return;
						}
						// only plain text values are combined; dates and numbers keep the first value
						if (typeof vOld === "string" && typeof vNew === "string" && NUMERIC_FIELDS.indexOf(sField) === -1) {
							var aValues = vOld.split(", ");
							if (aValues.indexOf(vNew) === -1) {
								aValues.push(vNew);
								oExisting[sField] = aValues.join(", ");
							}
						}
					});
				});
				return aMerged;
			},

			_buildContent: function (aOrders, aOperations) {
				var b = this.oBundle;
				var aHtml = [];
				var sTitle = b.getText("OperationListTitle");

				// absolute URL: the new window is about:blank, so relative paths would not resolve
				var sLogoUrl = new URL(sap.ui.require.toUrl("zrift/rsh/eam/ordergantts1/images/riftprint.png"), window.location.href).href;
				var sPrintText = this._esc(b.getText("OperationListPrint"));
				// inline SVG icons (the SAP icon font is not available in the new window)
				var sPrintIcon =
					"<svg viewBox='0 0 24 24' aria-hidden='true'><path fill='currentColor' d='M6 2h12v5H6z'/>" +
					"<path fill='currentColor' d='M4 8h16a2 2 0 0 1 2 2v7h-4v5H6v-5H2v-7a2 2 0 0 1 2-2zm4 7v5h8v-5z'/></svg>";
				var sPdfIcon =
					"<svg viewBox='0 0 24 24' aria-hidden='true'><path fill='currentColor' d='M6 2h9l5 5v15H6z' opacity='.35'/>" +
					"<path fill='currentColor' d='M14 2l6 6h-6z'/>" +
					"<text x='13' y='19' text-anchor='middle' font-size='7' font-weight='bold' font-family='Arial' fill='currentColor'>PDF</text></svg>";
				aHtml.push(
					"<div class='toolbar'>" +
						"<button onclick='window.print()' title='" + sPrintText + "' aria-label='" + sPrintText + "'>" + sPrintIcon + sPdfIcon + "</button>" +
						"<img class='logo' alt='Rift Print' src='" + this._esc(sLogoUrl) + "'>" +
						"</div>"
				);
				aHtml.push("<h1>" + this._esc(sTitle) + "</h1>");
				aHtml.push(
					"<p class='meta'>" +
						this._esc(b.getText("OperationListGeneratedOn", [this._oDateTimeFormat.format(new Date())])) +
						" &middot; " +
						this._esc(b.getText("OperationListCounts", [aOrders.length, aOperations.length])) +
						"</p>"
				);

				if (aOperations.length === 0) {
					aHtml.push("<p class='info'>" + this._esc(b.getText("OperationListNoOperations")) + "</p>");
					return aHtml.join("");
				}

				var aColumns = [
					{ text: b.getText("OperationListColOperation"), value: function (o) {
						return o.MaintenanceOrderOperation + (o.MaintenanceOrderSubOperation ? " / " + o.MaintenanceOrderSubOperation : "");
					} },
					{ text: b.getText("OperationListColDescription"), value: function (o) { return o.OperationDescription; } },
					{ text: b.getText("OperationListColControlKey"), value: function (o) { return o.OperationControlKey; } },
					{ text: b.getText("OperationListColWorkCenter"), value: function (o) { return this._join(o.WorkCenter, o.Plant, " / "); }.bind(this) },
					{ text: b.getText("OperationListColTechObject"), value: function (o) {
						return this._join(o.OperationTechnicalObjectLabel, o.OperationTechnicalObjectDesc, " - ");
					}.bind(this) },
					{ text: b.getText("OperationListColStart"), value: function (o) { return this._formatDate(o.OrderOperationStartDateTime); }.bind(this) },
					{ text: b.getText("OperationListColEnd"), value: function (o) { return this._formatDate(o.OrderOperationEndDateTime); }.bind(this) },
					{ text: b.getText("OperationListColDuration"), num: true, value: function (o) {
						return this._qty(o.OperationDuration, o.OperationDurationUnit);
					}.bind(this) },
					{ text: b.getText("OperationListColPlannedWork"), num: true, value: function (o) {
						return this._qty(o.OperationPlannedWork, o.OperationPlannedWorkUnit);
					}.bind(this) },
					{ text: b.getText("OperationListColActualWork"), num: true, value: function (o) {
						return this._qty(o.ActualWorkQuantity, o.ActualWorkQuantityUnit);
					}.bind(this) },
					{ text: b.getText("OperationListColStatus"), value: function (o) {
						return this._join(o.ProcessingStatusText, o.MaintOrdOpCnctntdActvUserSts, " - ");
					}.bind(this) },
					{ text: b.getText("OperationListColPersons"), value: function (o) { return o.ConcatenatedAssignedPersonsTxt; } }
				];

				aHtml.push("<table><thead><tr>");
				aColumns.forEach(
					function (oCol) {
						aHtml.push("<th" + (oCol.num ? " class='num'" : "") + ">" + this._esc(oCol.text) + "</th>");
					}.bind(this)
				);
				aHtml.push("</tr></thead><tbody>");

				var sCurrentOrder = null;
				aOperations.forEach(
					function (oOp) {
						if (oOp.MaintenanceOrder !== sCurrentOrder) {
							sCurrentOrder = oOp.MaintenanceOrder;
							var aInfo = [
								this._label(b.getText("OperationListOrderType"), oOp.OrderType),
								this._label(b.getText("OperationListPriority"), oOp.MaintPriorityDesc),
								this._label(b.getText("OperationListNotification"), oOp.MaintenanceNotification),
								this._label(
									b.getText("OperationListColTechObject"),
									this._join(oOp.TechnicalObjectLabel, oOp.TechnicalObjectDescription, " - ")
								)
							].filter(Boolean);
							aHtml.push(
								"<tr class='order'><td colspan='" + aColumns.length + "'><strong>" +
									this._esc(b.getText("OperationListOrder", [oOp.MaintenanceOrder])) +
									"</strong>" +
									(oOp.MaintenanceOrderDesc ? " &ndash; " + this._esc(oOp.MaintenanceOrderDesc) : "") +
									(aInfo.length ? "<span class='info'>" + aInfo.join(" &middot; ") + "</span>" : "") +
									"</td></tr>"
							);
						}
						aHtml.push("<tr>");
						aColumns.forEach(
							function (oCol) {
								aHtml.push("<td" + (oCol.num ? " class='num'" : "") + ">" + this._esc(oCol.value(oOp)) + "</td>");
							}.bind(this)
						);
						aHtml.push("</tr>");
					}.bind(this)
				);
				aHtml.push("</tbody></table>");
				return aHtml.join("");
			},

			_writeDocument: function (oWindow, sBody, bPrint) {
				var sTitle = this._esc(this.oBundle.getText("OperationListTitle"));
				var sCss =
					"@page{size:A4 landscape;margin:12mm}" +
					"body{font-family:Arial,Helvetica,sans-serif;font-size:10px;color:#222;margin:16px}" +
					"h1{font-size:16px;margin:0 0 4px}" +
					".meta{color:#666;margin:0 0 12px}" +
					".info{color:#666;margin-left:12px;font-weight:normal}" +
					"table{width:100%;border-collapse:collapse}" +
					"thead{display:table-header-group}" +
					"th,td{border:1px solid #ccc;padding:3px 5px;text-align:left;vertical-align:top}" +
					"th{background:#eef1f5}" +
					".num{text-align:right;white-space:nowrap}" +
					"tr{page-break-inside:avoid}" +
					"tr.order td{background:#f7f7f7;padding-top:6px}" +
					".toolbar{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:8px}" +
					".toolbar .logo{height:50px;width:auto;margin-left:auto}" +
					".toolbar button{display:inline-flex;align-items:center;gap:6px;padding:7px 14px;cursor:pointer;" +
					"background:#0a6ed1;color:#fff;border:1px solid #0a6ed1;border-radius:6px}" +
					".toolbar button:hover{background:#0854a0;border-color:#0854a0}" +
					".toolbar button:focus-visible{outline:2px solid #000;outline-offset:2px}" +
					".toolbar button svg{width:22px;height:22px}" +
					"@media print{.toolbar button{display:none}body{margin:0}th,tr.order td{-webkit-print-color-adjust:exact;print-color-adjust:exact}}";

				var oDoc = oWindow.document;
				oDoc.open();
				oDoc.write(
					"<!DOCTYPE html><html><head><meta charset='utf-8'><title>" + sTitle + "</title><style>" + sCss + "</style></head><body>" +
						sBody +
						"</body></html>"
				);
				oDoc.close();

				if (bPrint) {
					// wait until the logo is loaded (max. 3s) so it is part of the printout
					var iStart = Date.now();
					var fnPrint = function () {
						var oLogo = oDoc.querySelector("img.logo");
						if (oLogo && !oLogo.complete && Date.now() - iStart < 3000) {
							setTimeout(fnPrint, 100);
							return;
						}
						oWindow.focus();
						oWindow.print();
					};
					setTimeout(fnPrint, 300);
				}
			},

			_formatDate: function (oDate) {
				return oDate instanceof Date ? this._oDateTimeFormat.format(oDate) : "";
			},

			_qty: function (vValue, sUnit) {
				if (vValue === null || vValue === undefined || vValue === "") {
					return "";
				}
				return parseFloat(vValue) + (sUnit ? " " + sUnit : "");
			},

			_join: function (sA, sB, sSep) {
				return [sA, sB].filter(Boolean).join(sSep);
			},

			_label: function (sLabel, sValue) {
				return sValue ? this._esc(sLabel) + ": " + this._esc(sValue) : "";
			},

			_esc: function (vValue) {
				if (vValue === null || vValue === undefined) {
					return "";
				}
				return String(vValue)
					.replace(/&/g, "&amp;")
					.replace(/</g, "&lt;")
					.replace(/>/g, "&gt;")
					.replace(/"/g, "&quot;")
					.replace(/'/g, "&#39;");
			}
		});
	}
);
