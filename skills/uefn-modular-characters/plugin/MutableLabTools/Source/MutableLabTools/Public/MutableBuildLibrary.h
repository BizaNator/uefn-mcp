// mutable_build: editor helpers the modular character build needs beyond MutableGraphLibrary
// (graph authoring) and MutableLabCatalogLibrary (catalog / instance assets). Everything here is generic editor tooling:
//  * Blueprint graph read/repair: list every graph of a Blueprint (incl. level script), describe a graph as JSON (nodes,
//    titles, positions, comment boxes, pin links), remove a node, add a CallFunction node, compile with the message log.
//    Used to retarget the duplicated CharCreator creator UI (UE 5.8: CustomizableSkeletalComponent.CustomizableObjectInstance
//    is no longer Blueprint-visible; the copies call GetCustomizableObjectInstance() instead).
//  * Thumbnails: render an asset's editor thumbnail (needs a real RHI) to a Texture2D asset + PNG (Mutable option UI
//    metadata thumbnails, rendered from the part itself).
//  * Screenshots: Slate screenshot of a top-level window (PIE window with UMG, asset editors), window resize, zoom every
//    open graph editor to fit (CO graph layout captures).
// Python: unreal.MutableBuildLibrary.*
#pragma once

#include "CoreMinimal.h"
#include "Kismet/BlueprintFunctionLibrary.h"
#include "MutableBuildLibrary.generated.h"

class UBlueprint;
class UEdGraph;
class UEdGraphNode;
class UTexture2D;
class UWorld;

UCLASS()
class UMutableBuildLibrary : public UBlueprintFunctionLibrary
{
	GENERATED_BODY()

public:
	/** Every graph of a Blueprint (ubergraph pages, functions, macros, delegate signatures and their sub-graphs). */
	UFUNCTION(BlueprintCallable, Category = "MutableLab|MutableBuild")
	static TArray<UEdGraph*> GetBlueprintGraphs(UBlueprint* Blueprint);

	/** The level script Blueprint of a map's persistent level (null if the level has none). */
	UFUNCTION(BlueprintCallable, Category = "MutableLab|MutableBuild")
	static UBlueprint* GetLevelScriptBlueprint(UWorld* World);

	/** JSON: {graph, nodes:[{name, class, title, x, y, w, h, comment, enabled, pins:[{name, dir, cat, subcat, obj, default,
	 *  hidden, links:[[node, pin]]}]}]}. Comment boxes (EdGraphNode_Comment) carry w/h and their text as title. */
	UFUNCTION(BlueprintCallable, Category = "MutableLab|MutableBuild")
	static FString DescribeGraph(UEdGraph* Graph, bool bWithPins);

	/** Node title (full title) as the graph editor draws it. */
	UFUNCTION(BlueprintCallable, Category = "MutableLab|MutableBuild")
	static FString GetNodeTitle(UEdGraphNode* Node);

	/** Break all links of a node and remove it from its graph (Blueprint-aware when the graph belongs to a Blueprint). */
	UFUNCTION(BlueprintCallable, Category = "MutableLab|MutableBuild")
	static bool RemoveNode(UEdGraphNode* Node);

	/** Break every link of one pin (direction "IN"/"OUT"). Returns the number of links broken, -1 if no such pin. */
	UFUNCTION(BlueprintCallable, Category = "MutableLab|MutableBuild")
	static int32 BreakPinLinks(UEdGraphNode* Node, const FString& PinName, const FString& Direction);

	/** Add a K2 CallFunction node for Class::FunctionName (pins allocated from the function signature). */
	UFUNCTION(BlueprintCallable, Category = "MutableLab|MutableBuild")
	static UEdGraphNode* AddCallFunctionNode(UEdGraph* Graph, UClass* FunctionClass, const FString& FunctionName, int32 X, int32 Y);

	/** Compile a Blueprint and return JSON {status, errors:[..], warnings:[..], notes:[..]} from the compiler results log. */
	UFUNCTION(BlueprintCallable, Category = "MutableLab|MutableBuild")
	static FString CompileBlueprintWithLog(UBlueprint* Blueprint);

	/** Render Asset's editor thumbnail at Size x Size (requires a real RHI) and write it as a Texture2D asset
	 *  (TexturePackagePath, UI texture group, sRGB, no mips; empty = no asset) and/or a PNG (PngPath; empty = no file).
	 *  Returns the texture (or null). */
	UFUNCTION(BlueprintCallable, Category = "MutableLab|MutableBuild")
	static UTexture2D* RenderThumbnail(UObject* Asset, int32 Size, const FString& TexturePackagePath, const FString& PngPath);

	/** Titles of all top-level Slate windows (debug aid for the screenshot helpers). */
	UFUNCTION(BlueprintCallable, Category = "MutableLab|MutableBuild")
	static TArray<FString> ListTopLevelWindows();

	/** Slate screenshot (includes UMG) of the first top-level window whose title contains TitleSubstring (empty = the
	 *  active window) to a PNG. Returns "WxH" or an error text starting with "ERR". */
	UFUNCTION(BlueprintCallable, Category = "MutableLab|MutableBuild")
	static FString TakeWindowScreenshot(const FString& TitleSubstring, const FString& PngPath);

	/** Resize + move the first top-level window whose title contains TitleSubstring. */
	UFUNCTION(BlueprintCallable, Category = "MutableLab|MutableBuild")
	static bool ResizeWindow(const FString& TitleSubstring, int32 Width, int32 Height, int32 X, int32 Y);

	/** IAssetTools::AdvancedCopyPackages (not exposed to Python in 5.8): duplicate every source package to its destination
	 *  package NAME (object renamed after the new package) and re-point references between the copies. Sources are only
	 *  loaded, never saved. Returns the engine's result. */
	UFUNCTION(BlueprintCallable, Category = "MutableLab|MutableBuild")
	static bool AdvancedCopyPackages(const TMap<FString, FString>& SourceToDestPackageNames, bool bCopyOverAllDestinationOverlaps);

	/** Replace object references (FArchiveReplaceObjectRef, outer and archetype refs ignored) inside every Root and, with
	 *  bIncludeInnerObjects, inside every object it contains (widget trees, graphs, nodes and pins, level actors, level
	 *  script). From[i] -> To[i]. Used to re-point the duplicated creator UI at the copies where AdvancedCopy left a
	 *  reference to the original (widget-tree instances, the level script). Returns the number of references replaced. */
	UFUNCTION(BlueprintCallable, Category = "MutableLab|MutableBuild")
	static int32 ReplaceObjectReferences(const TArray<UObject*>& Roots, const TArray<UObject*>& From, const TArray<UObject*>& To, bool bIncludeInnerObjects);

	/** FBlueprintEditorUtils::RefreshAllNodes (reconstruct every node after class / struct references changed). */
	UFUNCTION(BlueprintCallable, Category = "MutableLab|MutableBuild")
	static void RefreshAllNodes(UBlueprint* Blueprint);

	/** Start a Play-In-Editor session in its OWN window of Width x Height (no destination viewport; the Python
	 *  LevelEditorSubsystem.editor_request_begin_play plays inside the active level viewport). */
	UFUNCTION(BlueprintCallable, Category = "MutableLab|MutableBuild")
	static bool RequestPlayInNewWindow(int32 Width, int32 Height);

	/** In every open graph editor showing the nodes' graph: select exactly Nodes, zoom to fit them, then clear the selection
	 *  (a readable close-up of one comment box). Returns how many graph editors were focused. */
	UFUNCTION(BlueprintCallable, Category = "MutableLab|MutableBuild")
	static int32 FocusGraphNodes(const TArray<UEdGraphNode*>& Nodes, bool bKeepSelection);

	/** ZoomToFit on every SGraphEditor widget in every top-level window. Returns how many were found. */
	UFUNCTION(BlueprintCallable, Category = "MutableLab|MutableBuild")
	static int32 ZoomAllGraphEditorsToFit();

	/** asset access of Asset's package: 0 Private, 1 Public, 2 EpicInternal (EAssetAccessSpecifier), -1 no package.
	 *  Private UEFN packages are Private = PKG_NotExternallyReferenceable (0x800); a package created by the UE 5.8 route is
	 *  Public, and a 43.12 editor re-applies Private on load and dirties it. UE 5.8 Python has no getter or setter. */
	UFUNCTION(BlueprintCallable, Category = "MutableLab|MutableBuild")
	static int32 GetAssetAccess(UObject* Asset);

	/** UPackage::SetAssetAccessSpecifier on Asset's package (0 Private, 1 Public, 2 EpicInternal) and marks it dirty.
	 *  Returns false for a bad value or no package; true when the package now has that access. */
	UFUNCTION(BlueprintCallable, Category = "MutableLab|MutableBuild")
	static bool SetAssetAccess(UObject* Asset, int32 Access);

	/** The raw package flags of Asset's package (gate and receipts); -1 no package. */
	UFUNCTION(BlueprintCallable, Category = "MutableLab|MutableBuild")
	static int64 GetPackageFlags(UObject* Asset);
};
