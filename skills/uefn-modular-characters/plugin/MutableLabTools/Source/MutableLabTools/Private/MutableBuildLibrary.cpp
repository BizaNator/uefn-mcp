// mutable_build: see header. Public Engine/UnrealEd/Slate API only.
#include "MutableBuildLibrary.h"

#include "Engine/Blueprint.h"
#include "Engine/LevelScriptBlueprint.h"
#include "Engine/Level.h"
#include "Engine/World.h"
#include "Engine/Texture2D.h"
#include "EdGraph/EdGraph.h"
#include "EdGraph/EdGraphNode.h"
#include "EdGraph/EdGraphPin.h"
#include "EdGraphNode_Comment.h"
#include "K2Node_CallFunction.h"
#include "Kismet2/BlueprintEditorUtils.h"
#include "Kismet2/KismetEditorUtilities.h"
#include "Kismet2/CompilerResultsLog.h"
#include "Logging/TokenizedMessage.h"
#include "ObjectTools.h"
#include "Misc/ObjectThumbnail.h"
#include "ImageUtils.h"
#include "Misc/FileHelper.h"
#include "Misc/PackageName.h"
#include "UObject/Package.h"
#include "AssetRegistry/AssetRegistryModule.h"
#include "Framework/Application/SlateApplication.h"
#include "Widgets/SWindow.h"
#include "GraphEditor.h"
#include "AssetToolsModule.h"
#include "IAssetTools.h"
#include "Misc/Paths.h"
#include "Editor.h"
#include "Settings/LevelEditorPlaySettings.h"
#include "PlayInEditorDataTypes.h"
#include "Serialization/ArchiveReplaceObjectRef.h"
#include "UObject/UObjectHash.h"
#include "Dom/JsonObject.h"
#include "Serialization/JsonSerializer.h"
#include "Serialization/JsonWriter.h"

namespace
{
	FString ToJson(const TSharedRef<FJsonObject>& J)
	{
		FString Out;
		TSharedRef<TJsonWriter<>> W = TJsonWriterFactory<>::Create(&Out);
		FJsonSerializer::Serialize(J, W);
		return Out;
	}

	UEdGraphPin* FindPinDir(UEdGraphNode* Node, const FString& Name, EEdGraphPinDirection Dir)
	{
		if (!Node) return nullptr;
		for (UEdGraphPin* Pin : Node->Pins)
		{
			if (Pin && Pin->Direction == Dir && Pin->PinName.ToString().Equals(Name, ESearchCase::IgnoreCase)) return Pin;
		}
		for (UEdGraphPin* Pin : Node->Pins)
		{
			if (Pin && Pin->Direction == Dir && Node->GetPinDisplayName(Pin).ToString().Equals(Name, ESearchCase::IgnoreCase)) return Pin;
		}
		return nullptr;
	}

	void AllWindows(TArray<TSharedRef<SWindow>>& Out)
	{
		if (!FSlateApplication::IsInitialized()) return;
		TArray<TSharedRef<SWindow>> Stack(FSlateApplication::Get().GetTopLevelWindows());
		while (Stack.Num())
		{
			TSharedRef<SWindow> W = Stack.Pop();
			Out.Add(W);
			Stack.Append(W->GetChildWindows());
		}
	}

	TSharedPtr<SWindow> FindWindow(const FString& TitleSubstring)
	{
		if (!FSlateApplication::IsInitialized()) return nullptr;
		if (TitleSubstring.IsEmpty())
		{
			TSharedPtr<SWindow> Active = FSlateApplication::Get().GetActiveTopLevelWindow();
			if (Active.IsValid()) return Active;
		}
		TArray<TSharedRef<SWindow>> All;
		AllWindows(All);
		for (const TSharedRef<SWindow>& W : All)
		{
			if (TitleSubstring.IsEmpty() || W->GetTitle().ToString().Contains(TitleSubstring)) return W;
		}
		return nullptr;
	}

	void CollectGraphEditors(const TSharedRef<SWidget>& Widget, TArray<TSharedRef<SWidget>>& Out, int32 Depth)
	{
		if (Depth > 400) return;
		if (Widget->GetType() == FName(TEXT("SGraphEditor"))) Out.Add(Widget);
		FChildren* Children = Widget->GetChildren();
		if (!Children) return;
		for (int32 i = 0; i < Children->Num(); ++i) CollectGraphEditors(Children->GetChildAt(i), Out, Depth + 1);
	}
}

TArray<UEdGraph*> UMutableBuildLibrary::GetBlueprintGraphs(UBlueprint* Blueprint)
{
	TArray<UEdGraph*> Out;
	if (Blueprint) Blueprint->GetAllGraphs(Out);
	return Out;
}

UBlueprint* UMutableBuildLibrary::GetLevelScriptBlueprint(UWorld* World)
{
	if (!World || !World->PersistentLevel) return nullptr;
	return World->PersistentLevel->GetLevelScriptBlueprint(/*bDontCreate*/ true);
}

FString UMutableBuildLibrary::GetNodeTitle(UEdGraphNode* Node)
{
	return Node ? Node->GetNodeTitle(ENodeTitleType::FullTitle).ToString() : FString();
}

FString UMutableBuildLibrary::DescribeGraph(UEdGraph* Graph, bool bWithPins)
{
	TSharedRef<FJsonObject> J = MakeShared<FJsonObject>();
	if (!Graph) { J->SetStringField(TEXT("error"), TEXT("null graph")); return ToJson(J); }
	J->SetStringField(TEXT("graph"), Graph->GetName());
	J->SetStringField(TEXT("path"), Graph->GetPathName());
	J->SetStringField(TEXT("schema"), Graph->GetSchema() ? Graph->GetSchema()->GetClass()->GetName() : TEXT(""));
	TArray<TSharedPtr<FJsonValue>> Nodes;
	for (UEdGraphNode* N : Graph->Nodes)
	{
		if (!N) continue;
		TSharedRef<FJsonObject> O = MakeShared<FJsonObject>();
		O->SetStringField(TEXT("name"), N->GetName());
		O->SetStringField(TEXT("class"), N->GetClass()->GetName());
		O->SetStringField(TEXT("title"), N->GetNodeTitle(ENodeTitleType::FullTitle).ToString());
		O->SetNumberField(TEXT("x"), N->NodePosX);
		O->SetNumberField(TEXT("y"), N->NodePosY);
		O->SetNumberField(TEXT("w"), N->NodeWidth);
		O->SetNumberField(TEXT("h"), N->NodeHeight);
		O->SetStringField(TEXT("comment"), N->NodeComment);
		O->SetBoolField(TEXT("enabled"), N->IsNodeEnabled());
		if (const UEdGraphNode_Comment* C = Cast<UEdGraphNode_Comment>(N))
		{
			O->SetBoolField(TEXT("is_comment"), true);
			O->SetStringField(TEXT("color"), C->CommentColor.ToString());
		}
		if (bWithPins)
		{
			TArray<TSharedPtr<FJsonValue>> Pins;
			for (UEdGraphPin* P : N->Pins)
			{
				if (!P) continue;
				TSharedRef<FJsonObject> PO = MakeShared<FJsonObject>();
				PO->SetStringField(TEXT("name"), P->PinName.ToString());
				PO->SetStringField(TEXT("display"), N->GetPinDisplayName(P).ToString());
				PO->SetStringField(TEXT("dir"), P->Direction == EGPD_Input ? TEXT("IN") : TEXT("OUT"));
				PO->SetStringField(TEXT("cat"), P->PinType.PinCategory.ToString());
				PO->SetStringField(TEXT("subcat"), P->PinType.PinSubCategory.ToString());
				PO->SetStringField(TEXT("obj"), P->PinType.PinSubCategoryObject.IsValid() ? P->PinType.PinSubCategoryObject->GetPathName() : TEXT(""));
				PO->SetStringField(TEXT("default"), P->DefaultObject ? P->DefaultObject->GetPathName() : (P->DefaultValue.IsEmpty() ? P->DefaultTextValue.ToString() : P->DefaultValue));
				PO->SetBoolField(TEXT("hidden"), P->bHidden);
				TArray<TSharedPtr<FJsonValue>> Links;
				for (UEdGraphPin* L : P->LinkedTo)
				{
					if (!L || !L->GetOwningNodeUnchecked()) continue;
					TArray<TSharedPtr<FJsonValue>> Pair;
					Pair.Add(MakeShared<FJsonValueString>(L->GetOwningNode()->GetName()));
					Pair.Add(MakeShared<FJsonValueString>(L->PinName.ToString()));
					Links.Add(MakeShared<FJsonValueArray>(Pair));
				}
				PO->SetArrayField(TEXT("links"), Links);
				Pins.Add(MakeShared<FJsonValueObject>(PO));
			}
			O->SetArrayField(TEXT("pins"), Pins);
		}
		Nodes.Add(MakeShared<FJsonValueObject>(O));
	}
	J->SetArrayField(TEXT("nodes"), Nodes);
	return ToJson(J);
}

bool UMutableBuildLibrary::RemoveNode(UEdGraphNode* Node)
{
	if (!Node || !Node->GetGraph()) return false;
	if (UBlueprint* BP = FBlueprintEditorUtils::FindBlueprintForNode(Node))
	{
		FBlueprintEditorUtils::RemoveNode(BP, Node, /*bDontRecompile*/ true);
		return true;
	}
	UEdGraph* Graph = Node->GetGraph();
	Graph->Modify();
	Node->BreakAllNodeLinks();
	Graph->RemoveNode(Node);
	return true;
}

int32 UMutableBuildLibrary::BreakPinLinks(UEdGraphNode* Node, const FString& PinName, const FString& Direction)
{
	UEdGraphPin* P = FindPinDir(Node, PinName, Direction.Equals(TEXT("OUT"), ESearchCase::IgnoreCase) ? EGPD_Output : EGPD_Input);
	if (!P) return -1;
	const int32 N = P->LinkedTo.Num();
	Node->Modify();
	P->BreakAllPinLinks(/*bNotifyNodes*/ true);
	return N;
}

UEdGraphNode* UMutableBuildLibrary::AddCallFunctionNode(UEdGraph* Graph, UClass* FunctionClass, const FString& FunctionName, int32 X, int32 Y)
{
	UFunction* Fn = FunctionClass ? FunctionClass->FindFunctionByName(FName(*FunctionName)) : nullptr;
	if (!Graph || !Fn) return nullptr;
	Graph->Modify();
	UK2Node_CallFunction* N = NewObject<UK2Node_CallFunction>(Graph, NAME_None, RF_Transactional);
	N->CreateNewGuid();
	N->SetFromFunction(Fn);
	N->NodePosX = X;
	N->NodePosY = Y;
	Graph->AddNode(N, /*bFromUI*/ false, /*bSelectNewNode*/ false);
	N->PostPlacedNewNode();
	N->AllocateDefaultPins();
	return N;
}

FString UMutableBuildLibrary::CompileBlueprintWithLog(UBlueprint* Blueprint)
{
	TSharedRef<FJsonObject> J = MakeShared<FJsonObject>();
	if (!Blueprint) { J->SetStringField(TEXT("error"), TEXT("null blueprint")); return ToJson(J); }
	FCompilerResultsLog Results;
	Results.SetSourcePath(Blueprint->GetPathName());
	Results.bSilentMode = true;
	FKismetEditorUtilities::CompileBlueprint(Blueprint, EBlueprintCompileOptions::SkipGarbageCollection, &Results);
	TArray<TSharedPtr<FJsonValue>> Errors, Warnings, Notes;
	for (const TSharedRef<FTokenizedMessage>& M : Results.Messages)
	{
		TSharedPtr<FJsonValue> V = MakeShared<FJsonValueString>(M->ToText().ToString());
		switch (M->GetSeverity())
		{
		case EMessageSeverity::Error: Errors.Add(V); break;
		case EMessageSeverity::Warning:
		case EMessageSeverity::PerformanceWarning: Warnings.Add(V); break;
		default: Notes.Add(V); break;
		}
	}
	FString Status;
	switch (Blueprint->Status)
	{
	case BS_UpToDate: Status = TEXT("BS_UP_TO_DATE"); break;
	case BS_UpToDateWithWarnings: Status = TEXT("BS_UP_TO_DATE_WITH_WARNINGS"); break;
	case BS_Error: Status = TEXT("BS_ERROR"); break;
	case BS_Dirty: Status = TEXT("BS_DIRTY"); break;
	default: Status = FString::FromInt((int32)Blueprint->Status); break;
	}
	J->SetStringField(TEXT("blueprint"), Blueprint->GetPathName());
	J->SetStringField(TEXT("status"), Status);
	J->SetNumberField(TEXT("num_errors"), Results.NumErrors);
	J->SetNumberField(TEXT("num_warnings"), Results.NumWarnings);
	J->SetArrayField(TEXT("errors"), Errors);
	J->SetArrayField(TEXT("warnings"), Warnings);
	J->SetArrayField(TEXT("notes"), Notes);
	return ToJson(J);
}

UTexture2D* UMutableBuildLibrary::RenderThumbnail(UObject* Asset, int32 Size, const FString& TexturePackagePath, const FString& PngPath)
{
	if (!Asset || Size <= 0) return nullptr;
	FObjectThumbnail Thumb;
	ThumbnailTools::RenderThumbnail(Asset, Size, Size, ThumbnailTools::EThumbnailTextureFlushMode::AlwaysFlush, nullptr, &Thumb);
	const int32 W = Thumb.GetImageWidth();
	const int32 H = Thumb.GetImageHeight();
	const TArray<uint8>& Raw = Thumb.GetUncompressedImageData();
	if (W <= 0 || H <= 0 || Raw.Num() < W * H * 4) return nullptr;
	TArray<FColor> Colors;
	Colors.SetNumUninitialized(W * H);
	FMemory::Memcpy(Colors.GetData(), Raw.GetData(), (SIZE_T)W * H * 4);
	for (FColor& C : Colors) C.A = 255;
	if (!PngPath.IsEmpty())
	{
		TArray64<uint8> Png;
		FImageUtils::PNGCompressImageArray(W, H, TArrayView64<const FColor>(Colors.GetData(), Colors.Num()), Png);
		FFileHelper::SaveArrayToFile(Png, *PngPath);
	}
	if (TexturePackagePath.IsEmpty()) return nullptr;
	const FString Name = FPackageName::GetLongPackageAssetName(TexturePackagePath);
	UPackage* Pkg = CreatePackage(*TexturePackagePath);
	Pkg->FullyLoad();
	FCreateTexture2DParameters Params;
	Params.bUseAlpha = false;
	Params.bSRGB = true;
	Params.CompressionSettings = TC_Default;
	Params.MipGenSettings = TMGS_NoMipmaps;
	Params.TextureGroup = TEXTUREGROUP_UI;
	UTexture2D* Tex = FImageUtils::CreateTexture2D(W, H, Colors, Pkg, Name, RF_Public | RF_Standalone | RF_Transactional, Params);
	if (!Tex) return nullptr;
	Tex->LODGroup = TEXTUREGROUP_UI;
	Tex->PostEditChange();
	FAssetRegistryModule::AssetCreated(Tex);
	Pkg->MarkPackageDirty();
	return Tex;
}

TArray<FString> UMutableBuildLibrary::ListTopLevelWindows()
{
	TArray<FString> Out;
	if (!FSlateApplication::IsInitialized()) return Out;
	TArray<TSharedRef<SWindow>> All;
	AllWindows(All);
	for (const TSharedRef<SWindow>& W : All)
	{
		const FVector2D S = W->GetSizeInScreen();
		Out.Add(FString::Printf(TEXT("%s\t%dx%d\tvisible=%d"), *W->GetTitle().ToString(), (int32)S.X, (int32)S.Y, W->IsVisible() ? 1 : 0));
	}
	return Out;
}

FString UMutableBuildLibrary::TakeWindowScreenshot(const FString& TitleSubstring, const FString& PngPath)
{
	TSharedPtr<SWindow> Win = FindWindow(TitleSubstring);
	if (!Win.IsValid()) return TEXT("ERR no window matching '") + TitleSubstring + TEXT("'");
	TArray<FColor> Colors;
	FIntVector Size;
	if (!FSlateApplication::Get().TakeScreenshot(Win.ToSharedRef(), Colors, Size) || Size.X <= 0 || Size.Y <= 0)
	{
		return TEXT("ERR TakeScreenshot failed");
	}
	for (FColor& C : Colors) C.A = 255;
	TArray64<uint8> Png;
	FImageUtils::PNGCompressImageArray(Size.X, Size.Y, TArrayView64<const FColor>(Colors.GetData(), Colors.Num()), Png);
	if (!FFileHelper::SaveArrayToFile(Png, *PngPath)) return TEXT("ERR could not write ") + PngPath;
	return FString::Printf(TEXT("%dx%d"), Size.X, Size.Y);
}

bool UMutableBuildLibrary::ResizeWindow(const FString& TitleSubstring, int32 Width, int32 Height, int32 X, int32 Y)
{
	TSharedPtr<SWindow> Win = FindWindow(TitleSubstring);
	if (!Win.IsValid()) return false;
	Win->MoveWindowTo(FVector2D(X, Y));
	Win->Resize(FVector2D(Width, Height));
	return true;
}

int32 UMutableBuildLibrary::ZoomAllGraphEditorsToFit()
{
	if (!FSlateApplication::IsInitialized()) return 0;
	TArray<TSharedRef<SWidget>> Found;
	TArray<TSharedRef<SWindow>> All;
	AllWindows(All);
	for (const TSharedRef<SWindow>& W : All)
	{
		CollectGraphEditors(W, Found, 0);
	}
	for (const TSharedRef<SWidget>& G : Found)
	{
		StaticCastSharedRef<SGraphEditor>(G)->ZoomToFit(/*bOnlySelection*/ false);
	}
	return Found.Num();
}

bool UMutableBuildLibrary::AdvancedCopyPackages(const TMap<FString, FString>& SourceToDestPackageNames, bool bCopyOverAllDestinationOverlaps)
{
	TMap<FString, FString> Flat;
	for (const TPair<FString, FString>& P : SourceToDestPackageNames)
	{
		// the flattened map's values are destination LONG PACKAGE NAMES (the engine duplicates into Value and names the
		// object after its last path element; measured: a filename value fails "does not start with a '/'")
		if (!FPackageName::DoesPackageExist(P.Key)) continue;
		Flat.Add(P.Key, P.Value);
	}
	IAssetTools& Tools = FModuleManager::LoadModuleChecked<FAssetToolsModule>("AssetTools").Get();
	return Tools.AdvancedCopyPackages(Flat, /*bForceAutosave*/ false, bCopyOverAllDestinationOverlaps, nullptr, EMessageSeverity::Info);
}

namespace
{
	// The archive can follow references into inner objects. Record the object
	// that owns each reference before its first write, even during that traversal.
	class FUndoableReferenceReplacement final : public FArchiveReplaceObjectRef<UObject>
	{
	public:
		FUndoableReferenceReplacement(UObject* Root, const TMap<UObject*, UObject*>& Map)
			: FArchiveReplaceObjectRef(Root, Map, EArchiveReplaceObjectFlags::IgnoreOuterRef |
				EArchiveReplaceObjectFlags::IgnoreArchetypeRef | EArchiveReplaceObjectFlags::DelayStart)
		{
			SerializeSearchObject();
		}

		using FArchiveReplaceObjectRef::operator<<;
		FArchive& operator<<(UObject*& Reference) override
		{
			if (Reference && ReplacementMap.Contains(Reference) && !Recorded.Contains(SerializingObject))
			{
				SerializingObject->Modify();
				Recorded.Add(SerializingObject);
			}
			return FArchiveReplaceObjectRef::operator<<(Reference);
		}

	private:
		TSet<UObject*> Recorded;
	};
}

int32 UMutableBuildLibrary::ReplaceObjectReferences(const TArray<UObject*>& Roots, const TArray<UObject*>& From, const TArray<UObject*>& To, bool bIncludeInnerObjects)
{
	TMap<UObject*, UObject*> Map;
	for (int32 i = 0; i < From.Num() && i < To.Num(); ++i)
	{
		if (From[i] && To[i] && From[i] != To[i]) Map.Add(From[i], To[i]);
	}
	if (Map.Num() == 0) return 0;
	TArray<UObject*> Targets;
	for (UObject* R : Roots)
	{
		if (!R) continue;
		Targets.Add(R);
		if (bIncludeInnerObjects) GetObjectsWithOuter(R, Targets, /*bIncludeNestedObjects*/ true);
	}
	TSet<UObject*> Seen;
	int32 Count = 0;
	for (UObject* O : Targets)
	{
		if (!O || Seen.Contains(O)) continue;
		Seen.Add(O);
		FUndoableReferenceReplacement Ar(O, Map);
		if (Ar.GetCount() > 0)
		{
			O->MarkPackageDirty();
			Count += Ar.GetCount();
		}
	}
	return Count;
}

void UMutableBuildLibrary::RefreshAllNodes(UBlueprint* Blueprint)
{
	if (Blueprint) FBlueprintEditorUtils::RefreshAllNodes(Blueprint);
}

bool UMutableBuildLibrary::RequestPlayInNewWindow(int32 Width, int32 Height)
{
	if (!GEditor) return false;
	ULevelEditorPlaySettings* PS = DuplicateObject<ULevelEditorPlaySettings>(GetDefault<ULevelEditorPlaySettings>(), GetTransientPackage());
	PS->NewWindowWidth = Width;
	PS->NewWindowHeight = Height;
	PS->CenterNewWindow = true;
	PS->LastExecutedPlayModeType = PlayMode_InEditorFloating;
	FRequestPlaySessionParams Params;
	Params.WorldType = EPlaySessionWorldType::PlayInEditor;
	Params.SessionDestination = EPlaySessionDestinationType::InProcess;
	Params.EditorPlaySettings = PS;
	GEditor->RequestPlaySession(Params);
	return true;
}

int32 UMutableBuildLibrary::FocusGraphNodes(const TArray<UEdGraphNode*>& Nodes, bool bKeepSelection)
{
	if (!FSlateApplication::IsInitialized() || Nodes.Num() == 0 || !Nodes[0]) return 0;
	UEdGraph* Graph = Nodes[0]->GetGraph();
	TArray<TSharedRef<SWidget>> Found;
	TArray<TSharedRef<SWindow>> All;
	AllWindows(All);
	for (const TSharedRef<SWindow>& W : All) CollectGraphEditors(W, Found, 0);
	int32 N = 0;
	for (const TSharedRef<SWidget>& G : Found)
	{
		TSharedRef<SGraphEditor> Ed = StaticCastSharedRef<SGraphEditor>(G);
		if (Ed->GetCurrentGraph() != Graph) continue;
		Ed->ClearSelectionSet();
		for (UEdGraphNode* Node : Nodes) { if (Node) Ed->SetNodeSelection(Node, true); }
		Ed->ZoomToFit(/*bOnlySelection*/ true);
		if (!bKeepSelection) Ed->ClearSelectionSet();
		++N;
	}
	return N;
}

int32 UMutableBuildLibrary::GetAssetAccess(UObject* Asset)
{
	UPackage* Pkg = Asset ? Asset->GetPackage() : nullptr;
	return Pkg ? (int32)Pkg->GetAssetAccessSpecifier() : -1;
}

bool UMutableBuildLibrary::SetAssetAccess(UObject* Asset, int32 Access)
{
	UPackage* Pkg = Asset ? Asset->GetPackage() : nullptr;
	if (!Pkg || Access < 0 || Access > 2) return false;
	const EAssetAccessSpecifier Want = (EAssetAccessSpecifier)Access;
	if (Pkg->SetAssetAccessSpecifier(Want))
	{
		Pkg->MarkPackageDirty();
	}
	return Pkg->GetAssetAccessSpecifier() == Want;
}

int64 UMutableBuildLibrary::GetPackageFlags(UObject* Asset)
{
	UPackage* Pkg = Asset ? Asset->GetPackage() : nullptr;
	return Pkg ? (int64)Pkg->GetPackageFlags() : -1;
}
